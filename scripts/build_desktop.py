"""本机准备桌面资源、编译 Sidecar 并打包 Tauri 安装程序。"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
RESOURCES = FRONTEND / "src-tauri" / "resources"


def prepare_models(selection: str, endpoint: str, refresh: bool) -> None:
    # 模型清单与完整性校验只依赖标准库，下载另用 uv 隔离环境。
    sys.path.insert(0, str(BACKEND))
    from app.services.model_manager import MODEL_SPECS, _is_complete_model_dir, directory_size_bytes

    target = RESOURCES / "models"
    target.mkdir(parents=True, exist_ok=True)
    (target / ".gitkeep").touch()
    selected = [s for k, s in MODEL_SPECS.items() if selection in ("all", k)]
    keep = {s.slug for s in selected}
    for path in target.iterdir():
        if path.is_dir() and path.name not in keep:
            if path.is_symlink():
                path.unlink()
            else:
                shutil.rmtree(path)
    if selected and (
        refresh or any(not _is_complete_model_dir(target / s.slug, s) for s in selected)
    ):
        command = [
            "uv",
            "run",
            "--project",
            str(BACKEND),
            "--isolated",
            "--locked",
            "--with",
            "huggingface-hub>=0.26.0,<1.0.0",
            "python",
            "-m",
            "app.services.model_manager",
            "--models",
            selection,
            "--target-dir",
            str(target),
            "--hf-endpoint",
            endpoint,
        ]
        if refresh:
            command.append("--force")
        subprocess.run(command, cwd=BACKEND, check=True)
    for spec in selected:
        if not _is_complete_model_dir(target / spec.slug, spec):
            raise ValueError(f"模型资源不完整：{spec.slug}")
    extra_weight = next(target.rglob("*.bin"), None)
    if extra_weight is not None:
        raise ValueError(f"模型目录含有冗余 .bin 权重，请删除后重试：{extra_weight}")
    print(f"内置模型：{selection}，共 {directory_size_bytes(target) / (1024**2):.2f} MiB")


def _external_macos_dependency(binary: Path) -> str | None:
    info = subprocess.run(["otool", "-L", binary], capture_output=True, text=True, check=False)
    if info.returncode or not any(line.endswith(":") for line in info.stdout.splitlines()):
        return "无法读取 Mach-O 依赖"
    libraries = [
        line.strip().split(" (compatibility version")[0]
        for line in info.stdout.splitlines() if " (compatibility version" in line
    ]
    if any(lib.startswith("@rpath/") for lib in libraries):
        # @rpath 也可能展开为构建机的 Cellar 或其他本地目录。
        commands = subprocess.check_output(["otool", "-l", binary], text=True)
        libraries.extend(
            line.strip()[5:].split(" (offset ")[0].rstrip("/") + "/"
            for line in commands.splitlines() if line.strip().startswith("path ")
        )
    portable = ("/usr/lib/", "/System/Library/", "@rpath/", "@executable_path/", "@loader_path/")
    return next((lib for lib in libraries if not lib.startswith(portable)), None)


def prepare_ffmpeg(bundle: bool | None, source_dir: Path | None) -> None:
    target = RESOURCES / "bin"
    target.mkdir(parents=True, exist_ok=True)
    (target / ".gitkeep").touch()
    if source_dir and source_dir.resolve().is_relative_to(target.resolve()):
        raise ValueError("--ffmpeg-dir 需指定资源输出目录以外的源目录")
    for path in target.iterdir():
        if path.name != ".gitkeep":
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path)
            else:
                path.unlink()
    if bundle is False:
        print("已跳过内置 FFmpeg，运行时将自动检测系统 FFmpeg")
        return

    suffix = ".exe" if os.name == "nt" else ""
    names = [name + suffix for name in ("ffmpeg", "ffprobe")]
    if source_dir:
        directories = [source_dir]
    else:
        directories = [Path(p).resolve().parent for n in names if (p := shutil.which(n))]
    directory = next((d for d in directories if all((d / n).is_file() for n in names)), None)
    if directory is None:
        if source_dir or bundle:
            raise ValueError("请通过 --ffmpeg-dir 指定同时含有 ffmpeg 和 ffprobe 的便携目录")
        print("未检测到便携 FFmpeg，运行时将自动检测系统 FFmpeg")
        return

    binaries = [directory / n for n in names]
    if sys.platform == "darwin":
        for binary in binaries:
            reason = _external_macos_dependency(binary)
            if reason:
                message = (
                    f"{binary.name} 不是可独立分发的构建（{reason}）。Homebrew 动态链接版需在"
                    "运行机器上安装，可执行 brew install ffmpeg，或用 --ffmpeg-dir 指定静态构建。"
                )
                if bundle:
                    raise ValueError(message)
                print(f"{message}已自动跳过内置 FFmpeg。")
                return
    if os.name == "nt":
        binaries.extend(p for p in directory.glob("*.dll") if p.is_file())
    # 在与最终 bin 相邻的空目录验证搬移后的动态库查找，再发布这一组文件。
    with tempfile.TemporaryDirectory(prefix=".ffmpeg-", dir=target.parent) as work:
        staging = Path(work)
        for binary in binaries:
            dest = staging / binary.name
            shutil.copy2(binary, dest)
            if os.name != "nt":
                dest.chmod(dest.stat().st_mode | 0o111)
            if sys.platform == "darwin":
                subprocess.run(["codesign", "--force", "--sign", "-", dest], check=True)
        for name in names:
            try:
                subprocess.run(
                    [staging / name, "-version"], cwd=staging,
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5, check=True,
                )
            except (OSError, subprocess.SubprocessError) as exc:
                message = f"{name} 搬移后无法独立运行，请用 --ffmpeg-dir 指定完整的便携版本。"
                if bundle:
                    raise ValueError(message) from exc
                print(f"{message}已自动跳过内置 FFmpeg。")
                return
        for file in staging.iterdir():
            file.replace(target / file.name)
    print(f"已内置 FFmpeg：{directory}")


def build_sidecar(variant: str, torch: str) -> None:
    # 项目环境按变体与 wheel 来源分开，避免重用上次安装的 CPU/CUDA 包。
    venv = BACKEND / "build" / f"venv-{variant}-{torch}"
    python = venv / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    sync = ["uv", "sync", "--locked", "--no-default-groups", "--inexact", "--python", "3.11"]
    if variant == "ai":
        sync += ["--extra", "ai"]
    subprocess.run(
        sync, cwd=BACKEND, env={**os.environ, "UV_PROJECT_ENVIRONMENT": str(venv)}, check=True
    )
    install = ["uv", "pip", "install", "--python", str(python)]
    subprocess.run([*install, "pyinstaller"], cwd=BACKEND, check=True)
    build = [str(python), str(ROOT / "scripts" / "build_desktop_sidecar.py")]
    if variant == "ai":
        wheel = [*install, "torch"]
        if torch != "default" and sys.platform != "darwin":
            wheel += ["--index-url", f"https://download.pytorch.org/whl/{torch}"]
        subprocess.run(wheel, cwd=BACKEND, check=True)
        build.append("--with-ai")
    subprocess.run(build, cwd=ROOT, check=True)


def check_sidecar(variant: str) -> None:
    sidecar = RESOURCES / "sidecar"
    binary = sidecar / ("bsc-sidecar.exe" if os.name == "nt" else "bsc-sidecar")
    internal = sidecar / "_internal"
    if not binary.is_file() or not internal.is_dir():
        raise ValueError("--skip-sidecar 需要已有本平台的完整 Sidecar，请先去掉此参数构建")
    if (internal / "torch").is_dir() != (variant == "ai"):
        raise ValueError(f"已有 Sidecar 与 {variant} 变体不符，请去掉 --skip-sidecar 重新构建")
    subprocess.run([str(binary), "--help"], stdout=subprocess.DEVNULL, check=True)


def build_tauri(pnpm: str, portable_name: str | None = None) -> None:
    if not (FRONTEND / "node_modules").is_dir():
        subprocess.run([pnpm, "install", "--frozen-lockfile"], cwd=FRONTEND, check=True)
    resources = {f"resources/{name}": name for name in ("sidecar", "models", "bin")}
    config = {"bundle": {"resources": resources}}
    env = os.environ.copy()
    if sys.platform == "darwin":
        env.setdefault("CI", "true")
        env.setdefault("APPLE_SIGNING_IDENTITY", "-")
    with tempfile.TemporaryDirectory(prefix="bsc-tauri-") as work:
        overrides = Path(work) / "bundle.json"
        overrides.write_text(json.dumps(config), encoding="utf-8")
        command = [pnpm, "tauri:build", "--config", str(overrides)]
        if portable_name is not None:
            command.append("--no-bundle")
        subprocess.run(command, cwd=FRONTEND, env=env, check=True)

    cargo_target = Path(env.get("CARGO_TARGET_DIR", "target"))
    release = FRONTEND / "src-tauri" / cargo_target / "release"
    bundles = release / "bundle"
    if portable_name is not None:
        target = bundles / "portable" / portable_name
        target.parent.mkdir(parents=True, exist_ok=True)
        executable = release / "bililive-singing-clipper.exe"
        with tempfile.TemporaryDirectory(dir=target.parent) as work:
            staging = Path(work) / target.name
            with ZipFile(staging, "w", compression=ZIP_DEFLATED, compresslevel=1) as archive:
                archive.write(executable, executable.name)
                for name in resources.values():
                    for file in sorted((RESOURCES / name).rglob("*")):
                        if file.is_file() and file.name != ".gitkeep":
                            archive.write(file, file.relative_to(RESOURCES))
            staging.replace(target)
        print(f"{target}（{target.stat().st_size / (1024**2):.1f} MiB）")
        return
    for pattern in ("macos/*.app", "dmg/*.dmg", "nsis/*.exe", "msi/*.msi"):
        for artifact in sorted(bundles.glob(pattern)):
            if artifact.suffix == ".app":
                subprocess.run(["codesign", "--verify", "--deep", "--strict", artifact], check=True)
                size = sum(p.stat().st_size for p in artifact.rglob("*") if p.is_file())
            else:
                size = artifact.stat().st_size
            print(f"{artifact}（{size / (1024**2):.1f} MiB）")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--variant", choices=["ai", "lite"], default="ai", help="桌面版本，默认 ai")
    parser.add_argument(
        "--models", choices=["all", "smad", "none"], help="默认 AI 全部，Lite 无模型"
    )
    parser.add_argument(
        "--hf-endpoint",
        default=os.environ.get("HF_ENDPOINT") or "https://hf-mirror.com",
        help="模型下载镜像地址",
    )
    parser.add_argument(
        "--torch",
        choices=["default", "cpu", "cu124", "cu121", "cu118"],
        default="default",
        help="AI 版的 PyTorch wheel 来源",
    )
    ffmpeg = parser.add_mutually_exclusive_group()
    ffmpeg.add_argument(
        "--bundle-ffmpeg",
        dest="bundle_ffmpeg",
        action="store_true",
        help="要求内置便携 FFmpeg，默认自动检测",
    )
    ffmpeg.add_argument(
        "--no-bundle-ffmpeg", dest="bundle_ffmpeg", action="store_false", help="跳过内置 FFmpeg"
    )
    parser.set_defaults(bundle_ffmpeg=None)
    parser.add_argument("--ffmpeg-dir", type=Path, help="含 ffmpeg、ffprobe 及配套 DLL 的便携目录")
    parser.add_argument("--refresh-models", action="store_true", help="重新下载所选模型")
    parser.add_argument("--skip-sidecar", action="store_true", help="复用已有同变体 Sidecar")
    parser.add_argument("--skip-tauri", action="store_true", help="只准备资源与 Sidecar")
    parser.add_argument("--portable", action="store_true", help="Windows：生成便携 ZIP")
    args = parser.parse_args()
    if sys.version_info < (3, 11):
        parser.error("请使用 Python 3.11 或以上版本")
    if args.variant == "ai" and sys.platform == "darwin" and args.torch.startswith("cu"):
        parser.error("macOS 请使用默认 PyTorch 构建；CUDA wheel 适用于 Windows 或 Linux")
    if args.portable and (sys.platform != "win32" or args.skip_tauri):
        parser.error("--portable 仅用于 Windows 完整构建，不能和 --skip-tauri 同用")
    commands = {"uv": "请安装 Astral uv"}
    if not args.skip_tauri:
        commands.update(node="请安装 Node.js", pnpm="请安装 pnpm", cargo="请通过 rustup 安装 Rust")
    for name, instruction in commands.items():
        if not shutil.which(name):
            parser.error(f"找不到 {name}，{instruction} 并将它加入 PATH")
    try:
        if args.skip_sidecar:
            check_sidecar(args.variant)
        prepare_models(
            args.models or ("all" if args.variant == "ai" else "none"),
            args.hf_endpoint,
            args.refresh_models,
        )
        prepare_ffmpeg(args.bundle_ffmpeg, args.ffmpeg_dir)
        if not args.skip_sidecar:
            build_sidecar(args.variant, args.torch)
        if not args.skip_tauri:
            portable_name = (
                f"bililive-singing-clipper-{args.variant}-{args.torch}-windows-portable.zip"
                if args.portable else None
            )
            build_tauri(shutil.which("pnpm"), portable_name)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"构建失败：{exc}\n")


if __name__ == "__main__":
    main()
