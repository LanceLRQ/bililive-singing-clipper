import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from app.ai.adapters.ast_audioset import AstAudioSetAdapter
from app.ai.adapters.smad import SmadAdapter
from app.db.models import SystemSetting
from app.main import initialize_app_state
from app.services import ffmpeg_exporter, media_probe
from app.services.settings_service import APP_SETTINGS_KEY

SMAD = "duclvQ--smad"
AST = "MIT--ast-finetuned-audioset-10-10-0.4593"
MODEL_FILES = ("config.json", "preprocessor_config.json", "model.safetensors")
SMAD_FILES = ("configuration_smad.py", "feature_extraction_smad.py", "modeling_smad.py")


def write_model(path, smad=True):
    path.mkdir(parents=True, exist_ok=True)
    for name in MODEL_FILES + (SMAD_FILES if smad else ()):
        (path / name).write_bytes(b"x")
    return path


def test_model_resolution_and_snapshot_order(tmp_path):
    from app.services.model_manager import directory_size_bytes, resolve_model_source

    bundle = tmp_path / "resources"
    repo = "duclvQ/smad"

    def resolve():
        return resolve_model_source(repo, tmp_path, bundle)

    assert resolve() == (repo, False, "missing")
    bundled = write_model(bundle / SMAD)
    assert resolve() == (str(bundled), True, "bundled")
    snapshots = tmp_path / "huggingface" / f"models--{SMAD}" / "snapshots"
    old = write_model(snapshots / "old")
    latest = write_model(snapshots / "latest")
    (snapshots / "unexpected-file").touch()
    os.utime(old, (1, 1))
    assert resolve() == (str(latest), True, "cached")
    (latest / "model.safetensors").write_bytes(b"")
    assert resolve() == (str(old), True, "cached")
    local = write_model(tmp_path / "local" / SMAD)
    assert resolve_model_source("smad", tmp_path, bundle) == (str(local), True, "cached")
    (local / ".cache").mkdir()
    (local / ".cache" / "metadata").write_bytes(b"metadata")
    assert directory_size_bytes(local) == 6
    (local / "modeling_smad.py").unlink()
    assert resolve() == (str(old), True, "cached")
    (bundled / "configuration_smad.py").unlink()
    (old / "preprocessor_config.json").unlink()
    assert resolve() == (repo, False, "missing")


@pytest.mark.parametrize(
    "raw",
    [
        "example.org",
        "file:///tmp",
        "https://",
        "https://a b.org",
        "https://a\nb.org",
        "https://a\x00b.org",
        "https://[invalid",
    ],
)
def test_reject_invalid_mirror(raw):
    from app.services.model_manager import normalize_hf_endpoint

    with pytest.raises(ValueError, match="镜像地址"):
        normalize_hf_endpoint(raw)


def test_normalize_mirror():
    from app.services.model_manager import normalize_hf_endpoint

    assert normalize_hf_endpoint(" https://example.org/mirror/// ") == "https://example.org/mirror"
    assert normalize_hf_endpoint("   ", "https://default.test") == "https://default.test"


@pytest.mark.parametrize("adapter,slug", [(SmadAdapter, SMAD), (AstAudioSetAdapter, AST)])
@pytest.mark.parametrize("offline", [True, False])
def test_adapter_loads_from_selected_source(tmp_path, monkeypatch, adapter, slug, offline):
    hf_dir = tmp_path / "cache" / "huggingface"
    bundle = tmp_path / "bundle"
    smad = adapter is SmadAdapter
    if offline:
        write_model(bundle / slug, smad=smad)
    for name in ("HF_HOME", "HF_MODULES_CACHE", "HF_ENDPOINT"):
        monkeypatch.setenv(name, "https://old.test" if name == "HF_ENDPOINT" else "old-cache")
    extractor, classifier = Mock(), Mock()
    module = SimpleNamespace(
        AutoFeatureExtractor=extractor,
        ASTFeatureExtractor=extractor,
        AutoModelForAudioClassification=classifier,
        ASTForAudioClassification=classifier,
    )
    monkeypatch.setitem(sys.modules, "transformers", module)
    monkeypatch.setitem(sys.modules, "numpy", Mock())
    monkeypatch.setitem(sys.modules, "torch", SimpleNamespace(float32="float32"))
    instance = adapter(
        model_cache_dir=tmp_path / "cache",
        bundled_models_dir=bundle,
        hf_endpoint="https://new.test",
    )
    instance._ensure_loaded("cpu")
    assert Path(os.environ["HF_HOME"]) == hf_dir and hf_dir.is_dir()
    assert Path(os.environ["HF_MODULES_CACHE"]) == hf_dir / "modules"
    for factory in (extractor, classifier):
        args, kwargs = factory.from_pretrained.call_args
        if smad:
            assert kwargs["trust_remote_code"] is True
        if offline:
            assert args == (str(bundle / slug),) and kwargs["local_files_only"] is True
        else:
            assert args == (instance.model_id,) and kwargs["cache_dir"] == str(hf_dir)
            assert os.environ["HF_ENDPOINT"] == "https://new.test"


def test_web_settings_boundary(admin_client):
    assert admin_client.get("/api/settings").json()["onboarding_completed"] is True
    assert (
        admin_client.put("/api/settings", json={"onboarding_completed": False}).json()[
            "onboarding_completed"
        ]
        is True
    )
    for key in ("ffmpeg_path", "ffprobe_path"):
        assert admin_client.put("/api/settings", json={key: "/tmp/invalid"}).status_code == 403
        assert admin_client.get("/api/system/status").json()[key] is None
        assert admin_client.get("/api/settings").json()[key] == ""


def test_desktop_onboarding_new_legacy_and_persisted(sandbox_env, test_db_factory, admin_client):
    cfg = sandbox_env["settings"]
    cfg.desktop_mode = True
    with test_db_factory() as db:
        row = db.get(SystemSetting, APP_SETTINGS_KEY)
        db.delete(row)
        db.commit()
    initialize_app_state(cfg, test_db_factory)
    assert admin_client.get("/api/settings").json()["onboarding_completed"] is False
    for recording, expected in [("", False), ("/old-recordings", True)]:
        with test_db_factory() as db:
            db.get(SystemSetting, APP_SETTINGS_KEY).value = {
                "recording_dir": recording,
                "export_dir": "/old-exports",
            }
            db.commit()
        assert admin_client.get("/api/settings").json()["onboarding_completed"] is expected
    for completed in (False, True):
        assert admin_client.put(
            "/api/settings", json={"onboarding_completed": completed}
        ).is_success
        assert admin_client.get("/api/settings").json()["onboarding_completed"] is completed


@pytest.mark.skipif(os.name == "nt", reason="POSIX 可执行测试脚本")
def test_desktop_media_override_and_restore(sandbox_env, admin_client, test_db_factory):
    cfg = sandbox_env["settings"]
    cfg.desktop_mode = True
    tmp = sandbox_env["tmp_path"]
    directory = tmp / "media tools"
    directory.mkdir()
    ffmpeg, ffprobe = directory / "ffmpeg", directory / "ffprobe"
    for exe in (ffmpeg, ffprobe):
        exe.write_text(f'#!/bin/sh\n[ "$1" = "-version" ] && echo "{exe.name} version mock"\n')
        exe.chmod(0o755)
    try:
        saved = admin_client.put("/api/settings", json={"ffmpeg_path": str(directory)})
        assert saved.status_code == 200, saved.text
        assert saved.json()["ffprobe_path"] == str(ffprobe)
        assert ffmpeg_exporter._resolve_ffmpeg_binary() == str(ffmpeg)
        assert media_probe.resolve_ffprobe_bin() == str(ffprobe)
        assert admin_client.get("/api/system/status").json()["ffmpeg_path"] == str(ffmpeg)
        media_probe.set_runtime_media_overrides()
        initialize_app_state(cfg, test_db_factory)
        assert media_probe.resolve_ffmpeg_bin() == str(ffmpeg)
        explicit = admin_client.put(
            "/api/settings",
            json={
                "ffmpeg_path": str(ffmpeg),
                "ffprobe_path": "",
            },
        )
        assert explicit.json()["ffprobe_path"] == ""
        fake = tmp / "fake"
        fake.write_text("#!/bin/sh\nexit 1\n")
        fake.chmod(0o755)
        for bad in (fake, tmp / "absent"):
            assert (
                admin_client.put("/api/settings", json={"ffmpeg_path": str(bad)}).status_code == 400
            )
        assert ffmpeg_exporter._resolve_ffmpeg_binary() == str(ffmpeg)
        assert (
            admin_client.put("/api/settings", json={"ffmpeg_path": ""}).json()["ffmpeg_path"] == ""
        )
        assert media_probe.resolve_ffmpeg_bin() != str(ffmpeg)
        app_bin = tmp / "bin"
        directory.rename(app_bin)
        assert media_probe.resolve_ffmpeg_bin(cfg) == str(app_bin / "ffmpeg")
        status = admin_client.get("/api/system/status").json()
        assert status["ffmpeg_path"] == str(app_bin / "ffmpeg")
    finally:
        media_probe.set_runtime_media_overrides()


def test_models_api_permissions_and_paths(user_client, sandbox_env, test_db_factory):
    cfg = sandbox_env["settings"]
    cache = write_model(Path(cfg.model_cache_dir) / "local" / AST, smad=False)
    response = user_client.get("/api/system/models")
    assert response.status_code == 200
    smad, ast = response.json()["models"]
    assert (smad["key"], smad["status"], ast["key"], ast["status"]) == (
        "smad",
        "missing",
        "ast",
        "cached",
    )
    assert ast["local_path"] is None and str(cache) not in response.text
    assert ast["progress"] == 1 and ast["size_bytes"] == 3
    assert user_client.post("/api/system/models/download", json={}).status_code == 403
    assert user_client.post("/api/system/models/cancel").status_code == 403
    cfg.desktop_mode = True
    with test_db_factory() as db:
        row = db.get(SystemSetting, APP_SETTINGS_KEY)
        row.value = {
            **row.value,
            "ffmpeg_path": "/private/ffmpeg",
            "ffprobe_path": "/private/ffprobe",
        }
        db.commit()
    settings = user_client.get("/api/settings").json()
    assert settings["ffmpeg_path"] == settings["ffprobe_path"] == ""
    assert user_client.get("/api/system/models").json()["models"][1]["local_path"] == str(cache)


def test_hub_only_runtime_can_prefetch(admin_client, sandbox_env, monkeypatch):
    root = Path(sandbox_env["settings"].model_cache_dir) / "local"
    write_model(root / AST, smad=False)
    monkeypatch.setitem(sys.modules, "huggingface_hub", SimpleNamespace(snapshot_download=Mock()))
    monkeypatch.setitem(sys.modules, "torch", None)
    result = admin_client.post("/api/system/models/download", json={"model_keys": ["ast"]})
    assert result.status_code == 200
    assert result.json()["ai_runtime_available"] is False
    assert result.json()["models"][1]["status"] == "cached"


def test_lite_download_rejected(admin_client, monkeypatch):
    monkeypatch.setitem(sys.modules, "huggingface_hub", None)
    monkeypatch.setitem(sys.modules, "torch", None)
    response = admin_client.post("/api/system/models/download", json={})
    assert response.status_code == 400 and "缺少 AI 运行库" in response.text


def test_download_progress_cancel_retry_and_mirror(admin_client, monkeypatch):
    from app.services import model_manager

    manager = model_manager.ModelDownloadManager()
    monkeypatch.setattr("app.api.system.get_model_download_manager", lambda: manager)
    monkeypatch.setitem(sys.modules, "torch", Mock())
    monkeypatch.setitem(sys.modules, "huggingface_hub", Mock())
    started, cancelled = threading.Event(), threading.Event()
    calls = []

    def prefetch(spec, target_root, *, endpoint, cancel_event, progress_cb):
        calls.append(spec.slug)
        assert endpoint == "https://mirror.test"
        progress_cb(123, spec.expected_size_bytes)
        if len(calls) == 1:
            started.set()
            assert cancel_event.wait(5)
            cancelled.set()
            raise model_manager.ModelDownloadCancelledError("已取消模型下载")
        return write_model(Path(target_root) / spec.slug)

    def wait_idle():
        for _ in range(100):
            state = admin_client.get("/api/system/models").json()
            if not state["downloading"]:
                return state["models"][0]
            time.sleep(0.01)
        pytest.fail("模型下载线程未及时退出")

    monkeypatch.setattr(model_manager, "prefetch_model", prefetch)
    url = "/api/system/models/download"
    assert admin_client.post(url, json={"hf_endpoint": "bad mirror"}).status_code == 400
    assert admin_client.post(url, json={"model_keys": ["unknown"]}).status_code in (400, 422)
    resp = admin_client.post(url, json={"hf_endpoint": " https://mirror.test/ "})
    assert resp.status_code == 200, resp.text
    try:
        assert started.wait(2)
        item = admin_client.get("/api/system/models").json()["models"][0]
        assert item["status"] == "downloading" and item["downloaded_bytes"] == 123
        assert 0 < item["progress"] < 1
        assert admin_client.post(url, json={}).is_success
        assert admin_client.post("/api/system/models/cancel").is_success
        assert cancelled.wait(2)
        wait_idle()
        assert calls == [SMAD]
        assert admin_client.get("/api/settings").json()["hf_endpoint"] == "https://mirror.test"
        assert admin_client.post(url, json={"model_keys": ["smad"]}).is_success
        assert wait_idle()["status"] == "cached"
        assert calls == [SMAD, SMAD]
    finally:
        manager.cancel_download()


def test_build_cli_help():
    script = Path(__file__).resolve().parents[2] / "scripts" / "build_desktop.py"
    result = subprocess.run(
        [sys.executable, "-S", str(script), "--help"], capture_output=True, text=True
    )
    assert result.returncode == 0, result.stderr
    assert "--models" in result.stdout and "--skip-tauri" in result.stdout


@pytest.fixture
def download_transport(tmp_path, monkeypatch):
    """替换传输层，保留真实子进程、在途目录和替换操作。"""
    from textwrap import dedent

    lib = tmp_path / "fake-hub"
    (lib / "tqdm").mkdir(parents=True)
    (lib / "tqdm" / "__init__.py").touch()
    (lib / "tqdm" / "auto.py").write_text("class tqdm: pass\n")
    (lib / "huggingface_hub.py").write_text(
        dedent(f"""
        from fnmatch import fnmatch
        from types import SimpleNamespace
        import time

        errors = SimpleNamespace(LocalEntryNotFoundError=OSError, FileMetadataError=ValueError)

        def snapshot_download(*, local_dir, ignore_patterns, endpoint, **kwargs):
            cache = local_dir / ".cache" / "huggingface" / "download"
            cache.mkdir(parents=True)
            (cache / "model.incomplete").write_bytes(b"streamed bytes")
            if endpoint.endswith("slow.test"):
                time.sleep(10)
            for name in {MODEL_FILES!r} + ("pytorch_model.bin",):
                if not any(fnmatch(name, p) for p in ignore_patterns):
                    (local_dir / name).write_bytes(b"new")
            if endpoint.endswith("incomplete.test"):
                (local_dir / "model.safetensors").unlink()
    """)
    )
    monkeypatch.syspath_prepend(str(lib))
    return tmp_path / "target"


def test_prefetch_replaces_only_complete_model_and_filters_bin(download_transport):
    from app.services.model_manager import MODEL_SPECS, prefetch_model

    target = download_transport
    old = write_model(target / AST, smad=False)
    with pytest.raises(ValueError, match="不完整"):
        prefetch_model(MODEL_SPECS["ast"], target, endpoint="https://incomplete.test")
    assert list(target.iterdir()) == [old]
    assert (old / "model.safetensors").read_bytes() == b"x"

    result = prefetch_model(MODEL_SPECS["ast"], target, endpoint="https://working.test")
    assert result == old and list(target.iterdir()) == [result]
    assert {p.name for p in result.iterdir()} == set(MODEL_FILES)
    assert (result / "model.safetensors").read_bytes() == b"new"


def test_cancel_during_unfinished_file_cleans_staging_directory(download_transport):
    from app.services.model_manager import MODEL_SPECS, ModelDownloadCancelledError, prefetch_model

    cancel = threading.Event()

    def cancel_after_first_bytes(downloaded, total):
        assert 0 < downloaded <= total
        cancel.set()

    with pytest.raises(ModelDownloadCancelledError):
        prefetch_model(
            MODEL_SPECS["ast"],
            download_transport,
            endpoint="https://slow.test",
            progress_cb=cancel_after_first_bytes,
            cancel_event=cancel,
        )
    assert list(download_transport.iterdir()) == []


def test_mirror_change_after_hub_import_uses_new_endpoint(tmp_path, monkeypatch):
    from app.ai.adapters import load_audio_model

    snapshot = Mock(return_value=str(tmp_path / "downloaded"))
    monkeypatch.setenv("HF_ENDPOINT", "https://previous.test")
    monkeypatch.setenv("HF_HOME", "")
    monkeypatch.setenv("HF_MODULES_CACHE", "")
    monkeypatch.setitem(
        sys.modules, "huggingface_hub", SimpleNamespace(snapshot_download=snapshot, errors=Mock())
    )
    monkeypatch.setitem(
        sys.modules, "huggingface_hub.constants", SimpleNamespace(ENDPOINT="https://previous.test")
    )
    loader = Mock(return_value=("extractor", "classifier"))
    assert load_audio_model("duclvQ/smad", tmp_path, None, "https://next.test", loader) == (
        "extractor",
        "classifier",
    )
    assert snapshot.call_args.kwargs["endpoint"] == os.environ["HF_ENDPOINT"] == "https://next.test"
    loader.assert_called_once_with(str(tmp_path / "downloaded"), local_files_only=True)


def test_online_extractor_recovers_when_mirror_redirects_metadata(tmp_path, monkeypatch):
    from app.ai import adapters

    source = write_model(tmp_path / "snapshot")
    extractor = Mock()
    extractor.from_pretrained.side_effect = [OSError("Can't load feature extractor"), Mock()]
    classifier = Mock()
    for key in ("HF_HOME", "HF_MODULES_CACHE", "HF_ENDPOINT"):
        monkeypatch.setenv(key, "")
    monkeypatch.setitem(sys.modules, "torch", Mock())
    monkeypatch.setitem(sys.modules, "numpy", Mock())
    monkeypatch.setitem(
        sys.modules,
        "transformers",
        SimpleNamespace(
            AutoFeatureExtractor=extractor,
            AutoModelForAudioClassification=classifier,
        ),
    )
    snapshot = Mock(return_value=str(source))
    monkeypatch.setattr(adapters, "snapshot_download_from_mirror", snapshot)
    model = SmadAdapter(model_cache_dir=tmp_path, hf_endpoint="https://mirror.test")
    model._ensure_loaded("cpu")
    assert snapshot.call_args.kwargs["endpoint"] == "https://mirror.test"
    assert extractor.from_pretrained.call_args.args == (str(source),)
    assert classifier.from_pretrained.call_args.kwargs["local_files_only"] is True


def test_xet_disabled_by_default_and_respects_opt_in(tmp_path, monkeypatch):
    from app.services.model_manager import snapshot_download_from_mirror

    constants = SimpleNamespace(
        HF_HUB_DISABLE_XET=False,
        DOWNLOAD_CHUNK_SIZE=10 * 1024 * 1024,
        HF_HUB_DOWNLOAD_TIMEOUT=10,
    )
    fake_hub = SimpleNamespace(
        constants=constants,
        errors=SimpleNamespace(LocalEntryNotFoundError=OSError, FileMetadataError=ValueError),
        snapshot_download=Mock(return_value=str(tmp_path)),
    )
    monkeypatch.delenv("HF_HUB_DISABLE_XET", raising=False)
    monkeypatch.setitem(sys.modules, "huggingface_hub", fake_hub)
    snapshot_download_from_mirror("duclvQ/smad", endpoint="https://hf-mirror.com")
    assert os.environ["HF_HUB_DISABLE_XET"] == "1"
    assert constants.HF_HUB_DISABLE_XET is True
    assert constants.DOWNLOAD_CHUNK_SIZE == 262_144
    assert constants.HF_HUB_DOWNLOAD_TIMEOUT == 30

    constants.HF_HUB_DISABLE_XET = False
    monkeypatch.setenv("HF_HUB_DISABLE_XET", "0")
    snapshot_download_from_mirror("duclvQ/smad", endpoint="https://hf-mirror.com")
    assert constants.HF_HUB_DISABLE_XET is False
    assert constants.DOWNLOAD_CHUNK_SIZE == 262_144


def test_stalled_download_aborts_and_cleans_staging(download_transport):
    from app.services.model_manager import MODEL_SPECS, prefetch_model

    with pytest.raises(RuntimeError, match="超时"):
        prefetch_model(
            MODEL_SPECS["ast"],
            download_transport,
            endpoint="https://slow.test",
            stall_timeout_sec=0.35,
        )
    assert list(download_transport.iterdir()) == []


def test_chunked_interrupt_resumes_in_same_staging_dir(tmp_path, monkeypatch):
    from app.services import model_manager

    class FakeChunkedError(OSError):
        pass

    fake_exc = SimpleNamespace(
        ChunkedEncodingError=FakeChunkedError,
        ConnectionError=ConnectionError,
        Timeout=TimeoutError,
    )
    monkeypatch.setitem(sys.modules, "requests", SimpleNamespace(exceptions=fake_exc))
    monkeypatch.setitem(sys.modules, "requests.exceptions", fake_exc)
    monkeypatch.setitem(sys.modules, "tqdm", SimpleNamespace(auto=SimpleNamespace(tqdm=object)))
    monkeypatch.setitem(sys.modules, "tqdm.auto", SimpleNamespace(tqdm=object))

    target = tmp_path / "staging"
    target.mkdir()
    attempts = {"count": 0}

    def flaky_download(*, repo_id, endpoint, local_dir, **_kwargs):
        attempts["count"] += 1
        part = Path(local_dir) / ".cache" / "part.incomplete"
        part.parent.mkdir(parents=True, exist_ok=True)
        if attempts["count"] == 1:
            part.write_bytes(b"first-chunk")
            raise FakeChunkedError("IncompleteRead")
        assert part.read_bytes() == b"first-chunk"
        return str(local_dir)

    monkeypatch.setattr(model_manager, "snapshot_download_from_mirror", flaky_download)
    monkeypatch.setattr(model_manager.time, "sleep", lambda _s: None)
    model_manager._download_snapshot(
        model_manager.MODEL_SPECS["ast"], target, "https://hf-mirror.com", threading.Event()
    )
    assert attempts["count"] == 2


