"""桌面包和后端共用的模型清单、缓存查找与下载管理。"""

import argparse
import logging
import multiprocessing
import os
import re
import shutil
import threading
import time
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelSpec:
    repo_id: str
    slug: str
    display_name: str
    role: str
    expected_size_bytes: int
    required: bool
    required_files: tuple[str, ...]


MODEL_SPECS = {
    "smad": ModelSpec(
        "duclvQ/smad", "duclvQ--smad", "SMAD 唱歌检测主模型", "主检测模型（必需）",
        3_370_000, True, (
            "config.json", "preprocessor_config.json", "model.safetensors",
            "configuration_smad.py", "feature_extraction_smad.py", "modeling_smad.py",
        ),
    ),
    "ast": ModelSpec(
        "MIT/ast-finetuned-audioset-10-10-0.4593", "MIT--ast-finetuned-audioset-10-10-0.4593",
        "AST 清唱与歧义复核模型", "辅助复核模型（推荐）", 346_500_000, False,
        ("config.json", "preprocessor_config.json", "model.safetensors"),
    ),
}
IGNORE_PATTERNS = ["*.bin", "*.h5", "*.ot", "*.msgpack", "*.ckpt"]


def normalize_hf_endpoint(raw: str | None, default: str = "https://hf-mirror.com") -> str:
    value = raw if raw and raw.strip() else default
    url = value.strip(" ").rstrip("/")
    error = "镜像地址必须为有效的 http:// 或 https:// URL"
    if any(c.isspace() or unicodedata.category(c) == "Cc" for c in url):
        raise ValueError(error)
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
        parts.port  # 触发 urllib 对非法端口的校验。
        if parts.scheme not in ("http", "https") or not host:
            raise ValueError(error)
        if ":" not in host:  # urlsplit 已校验带方括号的 IPv6 地址。
            domain = host.encode("idna").decode().removesuffix(".")
            label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
            if len(domain) > 253 or not all(re.fullmatch(label, p) for p in domain.split(".")):
                raise ValueError(error)
    except (ValueError, UnicodeError):
        raise ValueError(error) from None
    return url


def _is_complete_model_dir(path: Path, spec: ModelSpec) -> bool:
    try:
        return all((path / name).is_file() for name in spec.required_files) and (
            path / "model.safetensors"
        ).stat().st_size > 0
    except FileNotFoundError:
        return False


def resolve_model_source(
    model_id_or_key: str, model_cache_dir: str | Path, bundled_models_dir: str | Path | None = None,
) -> tuple[str, bool, str]:
    spec = MODEL_SPECS.get(model_id_or_key) or next(
        (spec for spec in MODEL_SPECS.values() if spec.repo_id == model_id_or_key), None
    )
    if spec is None:
        return model_id_or_key, False, "missing"
    cache = Path(model_cache_dir)
    local = cache / "local" / spec.slug
    if _is_complete_model_dir(local, spec):
        return str(local), True, "cached"
    snapshots = cache / "huggingface" / f"models--{spec.slug}" / "snapshots"
    directories = (p for p in snapshots.glob("*") if p.is_dir())
    for snap in sorted(directories, key=lambda p: p.stat().st_mtime, reverse=True):
        if _is_complete_model_dir(snap, spec):
            return str(snap), True, "cached"
    if bundled_models_dir:
        bundled = Path(bundled_models_dir) / spec.slug
        if _is_complete_model_dir(bundled, spec):
            return str(bundled), True, "bundled"
    return spec.repo_id, False, "missing"


def _directory_bytes(path: Path, *, include_cache: bool) -> int:
    size = 0
    for root, dirs, files in os.walk(path):
        if not include_cache and ".cache" in dirs:
            dirs.remove(".cache")
        for name in files:
            try:
                size += (Path(root) / name).stat().st_size
            except FileNotFoundError:
                pass  # Hub 下载完成时会移动在途文件。
    return size


def directory_size_bytes(path: Path) -> int:
    return _directory_bytes(path, include_cache=False)


class ModelDownloadCancelledError(RuntimeError):
    pass


def _disable_xet_unless_opted_in() -> None:
    disable_xet = os.environ.get("HF_HUB_DISABLE_XET") != "0"
    if disable_xet:
        os.environ["HF_HUB_DISABLE_XET"] = "1"
    try:
        import huggingface_hub
    except ImportError:
        return

    constants = getattr(huggingface_hub, "constants", None)
    if constants is None:
        return
    if disable_xet and hasattr(constants, "HF_HUB_DISABLE_XET"):
        constants.HF_HUB_DISABLE_XET = True
    # 默认 10 MiB 分块才落盘一次，慢速连接容易误触发无进展看门狗，改为 256 KiB。
    if hasattr(constants, "DOWNLOAD_CHUNK_SIZE"):
        constants.DOWNLOAD_CHUNK_SIZE = 262_144
    if hasattr(constants, "HF_HUB_DOWNLOAD_TIMEOUT"):
        constants.HF_HUB_DOWNLOAD_TIMEOUT = 30


def _retryable_download_errors() -> tuple[type[BaseException], ...]:
    errors: list[type[BaseException]] = [ConnectionError, TimeoutError]
    try:
        from requests import exceptions as req_exc
    except ImportError:
        return tuple(errors)
    for name in ("ChunkedEncodingError", "ConnectionError", "Timeout"):
        cls = getattr(req_exc, name, None)
        if isinstance(cls, type) and issubclass(cls, BaseException):
            errors.append(cls)
    return tuple(errors)


def snapshot_download_from_mirror(repo_id: str, *, endpoint: str, **kwargs) -> str:
    _disable_xet_unless_opted_in()
    from huggingface_hub import errors, snapshot_download

    try:
        return snapshot_download(repo_id=repo_id, endpoint=endpoint, token=False, **kwargs)
    except errors.LocalEntryNotFoundError as exc:
        if not isinstance(exc.__cause__, errors.FileMetadataError):
            raise
        # 部分镜像把 resolve 原样重定向到上游，却不提供 Hub 所需的提交元数据。
        # 只接受同一文件、同一提交的明确委派，带元数据的 LFS/Xet 由 Hub 原生处理。
        from huggingface_hub import HfApi, get_hf_file_metadata, hf_hub_url

        api = HfApi(endpoint=endpoint, token=False)
        revision = api.model_info(repo_id, revision=kwargs.get("revision") or "main").sha
        if not revision:
            raise
        url = hf_hub_url(repo_id, "config.json", revision=revision, endpoint=endpoint)
        metadata = get_hf_file_metadata(url, token=False)
        source, target = urlsplit(url), urlsplit(metadata.location)
        if (
            metadata.commit_hash or target.scheme not in ("http", "https") or not target.hostname
            or target.netloc == source.netloc or target.path != source.path
            or target.username is not None or target.query or target.fragment
        ):
            raise
        forwarded = target._replace(path=urlsplit(endpoint).path, query="", fragment="").geturl()
        # requests 只有在请求里缺少 Cookie 字段时才会附加会话中的 Cookie。
        kwargs.update(revision=revision, headers={"Cookie": ""})
        print(f"镜像已将此模型的下载请求重定向至 {target.hostname}，继续下载同一版本。", flush=True)
        return snapshot_download(repo_id=repo_id, endpoint=forwarded, token=False, **kwargs)


def _download_snapshot(
    spec: ModelSpec, tmp_dir: Path, endpoint: str, cancel_event=None,
) -> None:
    _disable_xet_unless_opted_in()
    from tqdm.auto import tqdm

    class InterruptibleProgress(tqdm):
        def update(self, n=1):
            if cancel_event is not None and cancel_event.is_set():
                raise ModelDownloadCancelledError("已取消模型下载")
            return super().update(n)

    retryable = _retryable_download_errors()
    last_bytes = -1
    for attempt in range(10):
        try:
            snapshot_download_from_mirror(
                repo_id=spec.repo_id, repo_type="model", local_dir=tmp_dir, endpoint=endpoint,
                cache_dir=tmp_dir / ".cache" / "hub", ignore_patterns=IGNORE_PATTERNS,
                tqdm_class=InterruptibleProgress,
            )
            return
        except retryable as exc:
            if cancel_event is not None and cancel_event.is_set():
                raise ModelDownloadCancelledError("已取消模型下载") from exc
            current_bytes = _directory_bytes(tmp_dir, include_cache=True)
            if attempt >= 9 or current_bytes <= last_bytes:
                raise
            last_bytes = current_bytes
            logger.warning(
                "模型 %s 传输中断（已缓存 %d B），准备断点续传：%s",
                spec.slug,
                current_bytes,
                exc,
            )
            try:
                from huggingface_hub.utils import reset_sessions

                reset_sessions()
            except Exception:
                pass
            time.sleep(1.0)


def prefetch_model(
    spec: ModelSpec, target_root: str | Path, *, endpoint: str,
    cancel_event: threading.Event | None = None,
    progress_cb: Callable[[int, int], None] | None = None,
    stall_timeout_sec: float = 120.0,
) -> Path:
    endpoint = normalize_hf_endpoint(endpoint)
    if cancel_event is not None and cancel_event.is_set():
        raise ModelDownloadCancelledError("已取消模型下载")
    target = Path(target_root) / spec.slug
    tmp_dir = target.with_name(f".downloading-{spec.slug}-{uuid4().hex}")
    tmp_dir.mkdir(parents=True)
    try:
        # Hub 0.x 的 tqdm_class 只接收整份文件完成事件。隔离传输才能在等待
        # 首包、下载大权重或卡流超时时及时终止，并在清理目录前收回所有写入者。
        ctx = multiprocessing.get_context("spawn")
        process = ctx.Process(target=_download_snapshot, args=(spec, tmp_dir, endpoint, None))
        process.start()
        observed_bytes = 0
        last_progress_at = time.monotonic()
        try:
            while process.is_alive():
                if cancel_event is not None and cancel_event.is_set():
                    raise ModelDownloadCancelledError("已取消模型下载")
                current_bytes = _directory_bytes(tmp_dir, include_cache=True)
                if current_bytes > observed_bytes:
                    observed_bytes = current_bytes
                    last_progress_at = time.monotonic()
                    if progress_cb is not None:
                        progress_cb(
                            min(observed_bytes, spec.expected_size_bytes),
                            spec.expected_size_bytes,
                        )
                elif (
                    stall_timeout_sec > 0
                    and (time.monotonic() - last_progress_at) >= stall_timeout_sec
                ):
                    raise RuntimeError(
                        "模型下载超时（长时间未收到数据），请检查网络连接或切换下载镜像"
                    )
                process.join(0.15)
            if cancel_event is not None and cancel_event.is_set():
                raise ModelDownloadCancelledError("已取消模型下载")
            if process.exitcode:
                raise RuntimeError("模型下载失败，请检查镜像地址、网络及磁盘空间")
        finally:
            if process.is_alive():
                process.terminate()
                process.join(1)
                if process.is_alive():
                    process.kill()
            process.join()
            process.close()
        if not _is_complete_model_dir(tmp_dir, spec):
            raise ValueError("下载的模型文件不完整")
        if (tmp_dir / ".cache").is_dir():
            shutil.rmtree(tmp_dir / ".cache")
        # 非空目录无法直接覆盖。先保留旧模型，若替换失败可立即恢复。
        backup = tmp_dir.with_name(tmp_dir.name + "-old")
        if target.exists():
            target.replace(backup)
        try:
            tmp_dir.replace(target)
        except OSError:
            if backup.exists():
                backup.replace(target)
            raise
        if backup.exists():
            shutil.rmtree(backup)
        if progress_cb is not None:
            progress_cb(spec.expected_size_bytes, spec.expected_size_bytes)
        return target
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


class ModelDownloadManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._cancel = threading.Event()
        self._thread: threading.Thread | None = None
        self._active_key: str | None = None
        self._downloaded = 0
        self._errors: dict[str, str] = {}

    def start_download(
        self, model_keys: list[str] | None, *, model_cache_dir: str | Path,
        bundled_models_dir: str | Path | None, hf_endpoint: str, force: bool = False,
    ) -> dict:
        keys = list(MODEL_SPECS) if model_keys is None else list(dict.fromkeys(model_keys))
        if any(key not in MODEL_SPECS for key in keys):
            raise ValueError("未知的模型标识")
        endpoint = normalize_hf_endpoint(hf_endpoint)
        with self._lock:
            if self._thread is not None:
                return {"downloading": True}
            keys = [
                key for key in keys
                if force or not resolve_model_source(key, model_cache_dir, bundled_models_dir)[1]
            ]
            if not keys:
                return {"downloading": False}
            for key in keys:
                self._errors.pop(key, None)
            self._cancel.clear()
            self._active_key = keys[0]
            self._downloaded = 0
            self._thread = threading.Thread(
                target=self._run, args=(keys, Path(model_cache_dir) / "local", endpoint),
                name="bsc-model-download", daemon=True,
            )
            self._thread.start()
            return {"downloading": True}

    def _run(self, keys: list[str], target: Path, endpoint: str) -> None:
        def progress(downloaded: int, _total: int) -> None:
            with self._lock:
                self._downloaded = downloaded

        try:
            for key in keys:
                with self._lock:
                    if self._cancel.is_set():
                        break
                    self._active_key = key
                    self._downloaded = 0
                try:
                    prefetch_model(
                        MODEL_SPECS[key], target, endpoint=endpoint,
                        cancel_event=self._cancel, progress_cb=progress,
                    )
                except ModelDownloadCancelledError:
                    break
                except Exception as exc:
                    logger.exception("下载模型 %s 失败", key)
                    with self._lock:
                        msg = str(exc)
                        self._errors[key] = (
                            msg
                            if msg.startswith("模型下载")
                            else "模型下载失败，请检查镜像地址、网络及磁盘空间"
                        )
        finally:
            with self._lock:
                self._thread = None
                self._active_key = None
                self._downloaded = 0

    def cancel_download(self) -> dict:
        with self._lock:
            self._cancel.set()
            return {"downloading": self._thread is not None}

    def get_status_snapshot(
        self, *, model_cache_dir: str | Path, bundled_models_dir: str | Path | None,
        hf_endpoint: str, ai_runtime_available: bool,
    ) -> dict:
        with self._lock:
            active, downloaded = self._active_key, self._downloaded
            errors = self._errors.copy()
        models = []
        for key, spec in MODEL_SPECS.items():
            path, local, kind = resolve_model_source(key, model_cache_dir, bundled_models_dir)
            size = directory_size_bytes(Path(path)) if local else 0
            status = kind
            done = size
            progress = float(local)
            if key == active:
                status = "downloading"
                done = min(downloaded, spec.expected_size_bytes)
                progress = done / spec.expected_size_bytes
            elif key in errors:
                status = "error"
            models.append({
                "key": key, "repo_id": spec.repo_id, "display_name": spec.display_name,
                "role": spec.role, "required": spec.required, "status": status,
                "source": kind if local else "none", "size_bytes": size,
                "expected_size_bytes": spec.expected_size_bytes, "progress": progress,
                "downloaded_bytes": done, "local_path": path if local else None,
                "error_message": errors.get(key),
            })
        return {
            "models": models, "downloading": active is not None,
            "hf_endpoint": hf_endpoint, "ai_runtime_available": ai_runtime_available,
        }


_manager = ModelDownloadManager()


def get_model_download_manager() -> ModelDownloadManager:
    return _manager


def main() -> None:
    parser = argparse.ArgumentParser(description="预下载桌面版 AI 模型")
    parser.add_argument("--models", choices=("all", "smad"), required=True)
    parser.add_argument("--target-dir", type=Path, required=True)
    parser.add_argument(
        "--hf-endpoint", default=os.environ.get("HF_ENDPOINT") or "https://hf-mirror.com",
    )
    parser.add_argument("--force", action="store_true", help="重新下载已完整的模型")
    args = parser.parse_args()
    try:
        endpoint = normalize_hf_endpoint(args.hf_endpoint)
        for key, spec in MODEL_SPECS.items():
            if args.models not in ("all", key):
                continue
            if not args.force and _is_complete_model_dir(args.target_dir / spec.slug, spec):
                print(f"已有完整模型：{spec.display_name}")
                continue
            print(f"正在下载：{spec.display_name}", flush=True)
            print(prefetch_model(spec, args.target_dir, endpoint=endpoint))
    except (OSError, ValueError, RuntimeError) as exc:
        parser.exit(1, f"模型准备失败：{exc}\n")


if __name__ == "__main__":
    main()
