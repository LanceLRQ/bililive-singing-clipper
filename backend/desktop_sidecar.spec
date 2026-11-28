# -*- mode: python ; coding: utf-8 -*-
import os
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

backend = Path(SPECPATH)
with_ai = os.environ.get("BSC_BUILD_WITH_AI") == "1"
ai_packages = ["torch", "transformers", "librosa", "numpy", "scipy", "safetensors", "huggingface_hub", "tqdm"]
excludes = ["PyQt5", "PyQt6", "PySide2", "PySide6", "tkinter", "pytest", "celery", "redis"]
datas = [(str(backend / "alembic.ini"), ".")]
for source in (backend / "alembic").rglob("*"):
    if source.is_file() and "__pycache__" not in source.parts:
        datas.append((str(source), str(source.parent.relative_to(backend))))
binaries = []
hidden = ["fastapi", "pydantic", "pydantic_settings", "sqlalchemy.dialects.sqlite.pysqlite"]
hidden += collect_submodules("app", filter=lambda name: not name.startswith("app.workers"))
hidden += collect_submodules("uvicorn")
if with_ai:
    # PyInstaller 的 torch / scipy / librosa hooks 会收集动态库和运行时数据。
    # Transformers 懒加载模型模块，需要显式收集，模块源码由其 hook 保留。
    hidden += ai_packages + collect_submodules("transformers")
else:
    excludes += ai_packages

analysis = Analysis(
    [str(backend / "app" / "desktop_entry.py")],
    pathex=[str(backend)], binaries=binaries, datas=datas, hiddenimports=hidden,
    excludes=excludes,
)
exe = EXE(
    PYZ(analysis.pure), analysis.scripts, [], exclude_binaries=True,
    name="bsc-sidecar", console=True, upx=False,
)
COLLECT(exe, analysis.binaries, analysis.datas, name="sidecar", upx=False)
