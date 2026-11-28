"""在已安装后端依赖和 PyInstaller 的 Python 环境中运行，可附加 --with-ai。"""

import argparse
import importlib.util
import os
import subprocess
import sys
import tempfile
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description="构建当前平台的桌面 Sidecar")
    parser.add_argument("--with-ai", action="store_true", help="包含已安装的 PyTorch 与 AI 依赖")
    args = parser.parse_args()
    required = ["PyInstaller", "fastapi", "sqlalchemy", "alembic", "uvicorn"]
    if args.with_ai:
        required += [
            "torch",
            "transformers",
            "librosa",
            "numpy",
            "scipy",
            "safetensors",
            "huggingface_hub",
        ]
    missing = [name for name in required if importlib.util.find_spec(name) is None]
    if missing:
        parser.error(f"当前 Python 环境缺少打包依赖：{', '.join(missing)}")

    root = Path(__file__).resolve().parents[1]
    backend = root / "backend"
    resources = root / "frontend" / "src-tauri" / "resources"
    with tempfile.TemporaryDirectory(prefix="bsc-sidecar-build-") as work:
        try:
            subprocess.run(
                [
                    sys.executable,
                    "-m",
                    "PyInstaller",
                    "--noconfirm",
                    "--workpath",
                    work,
                    "--distpath",
                    str(resources),
                    str(backend / "desktop_sidecar.spec"),
                ],
                cwd=backend,
                env={**os.environ, "BSC_BUILD_WITH_AI": str(int(args.with_ai))},
                check=True,
            )
        finally:
            # PyInstaller 的 COLLECT 会替换整个目录，保留版本库中的空占位文件。
            sidecar_dir = resources / "sidecar"
            sidecar_dir.mkdir(parents=True, exist_ok=True)
            (sidecar_dir / ".gitkeep").touch()
    executable = resources / "sidecar" / ("bsc-sidecar.exe" if os.name == "nt" else "bsc-sidecar")
    subprocess.run([str(executable), "--help"], check=True)
    print(f"已生成 {executable}")


if __name__ == "__main__":
    main()
