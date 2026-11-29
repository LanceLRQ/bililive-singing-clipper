"""本机桌面 Sidecar。宿主通过环境变量传入一次性令牌，通过 stdin 维持生命周期。"""

import argparse
import logging
import multiprocessing
import os
import secrets
import sys
import threading
from importlib.util import find_spec
from pathlib import Path

APP_NAME = "bililive-singing-clipper"
logger = logging.getLogger(__name__)


def _default_data_dir() -> Path:
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    elif os.name == "nt":
        base = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / APP_NAME


def _migrate() -> None:
    from alembic.config import Config
    from sqlalchemy import inspect

    from alembic import command
    from app.db.models import Base
    from app.db.session import get_engine

    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
    config = Config(str(root / "alembic.ini"))
    config.set_main_option("script_location", str(root / "alembic").replace("%", "%%"))
    try:
        command.upgrade(config, "head")
    except Exception:
        if not getattr(sys, "frozen", False) or inspect(get_engine()).get_table_names():
            raise
        logger.exception("首次运行的冻结包无法加载迁移，使用当前模型初始化空数据库")
        Base.metadata.create_all(get_engine())


def _parent_alive(pid: int) -> bool:
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return ctypes.get_last_error() == 5  # ERROR_ACCESS_DENIED
        try:
            code = wintypes.DWORD()
            return bool(kernel.GetExitCodeProcess(handle, ctypes.byref(code))) and code.value == 259
        finally:
            kernel.CloseHandle(handle)
    if os.getppid() != pid:
        return False
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description="bililive-singing-clipper 桌面后端")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8760, type=int)
    parser.add_argument("--data-dir", type=Path, default=_default_data_dir())
    parser.add_argument("--parent-pid", type=int)
    parser.add_argument("--ffmpeg-path")
    parser.add_argument("--ffprobe-path")
    parser.add_argument("--bundled-models-dir")
    parser.add_argument("--no-stdin-watchdog", action="store_true")
    args = parser.parse_args()
    if not os.environ.get("DESKTOP_AUTH_TOKEN", "").strip():
        parser.error("请通过 DESKTOP_AUTH_TOKEN 环境变量提供桌面认证令牌")
    if args.parent_pid is not None and args.parent_pid <= 0:
        parser.error("--parent-pid 必须是正整数")

    data_dir = args.data_dir.expanduser().resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    from sqlalchemy.engine import URL

    database_url = URL.create("sqlite", database=(data_dir / "app.db").as_posix())
    defaults = {
        "DESKTOP_MODE": "true",
        "TASK_EXECUTOR": "local",
        "ALLOW_ANY_LOCAL_DIRS": "true",
        "DATABASE_URL": database_url.render_as_string(),
        "REDIS_URL": "",
        "APP_CACHE_DIR": str(data_dir / "cache"),
        "MODEL_CACHE_DIR": str(data_dir / "models"),
        "DEFAULT_RECORDING_DIR": "",
        "DEFAULT_EXPORT_DIR": "",
        "ALLOWED_RECORDING_ROOTS": "",
        "ALLOWED_EXPORT_ROOTS": "",
        "SECRET_KEY": secrets.token_urlsafe(48),
        "ADMIN_PASSWORD": secrets.token_urlsafe(32),
    }
    for name, value in defaults.items():
        os.environ.setdefault(name, value)
    if args.ffmpeg_path:
        os.environ["FFMPEG_PATH"] = args.ffmpeg_path
    if args.bundled_models_dir:
        os.environ["BUNDLED_MODELS_DIR"] = args.bundled_models_dir
    elif getattr(sys, "frozen", False):
        # 本地便携包将 models 与 sidecar 安装在同一资源目录。
        bundled = Path(sys.executable).parent.parent / "models"
        if bundled.is_dir():
            os.environ.setdefault("BUNDLED_MODELS_DIR", str(bundled))
    if args.ffprobe_path:
        os.environ["FFPROBE_PATH"] = args.ffprobe_path

    if sys.platform == "win32" and find_spec("torch") is not None:
        # CUDA、NumPy 和 Transformers 的首次导入在 Windows 主线程完成，
        # 避免请求或识别线程首次加载原生扩展时阻塞本地 API。
        try:
            import torch  # noqa: F401
            from transformers import (  # noqa: F401
                ASTFeatureExtractor,
                ASTForAudioClassification,
                AutoFeatureExtractor,
                AutoModelForAudioClassification,
            )
        except (ImportError, OSError, RuntimeError):
            logger.exception("Windows AI 运行库初始化失败")

    import uvicorn

    from app.config import get_settings
    from app.db.session import reset_db_engine

    get_settings.cache_clear()
    reset_db_engine()
    _migrate()

    from app.main import create_app
    from app.services.local_runner import get_local_runner
    from app.services.model_manager import get_model_download_manager
    from app.services.subprocess_registry import terminate_all_subprocesses

    app = create_app()
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host=args.host,
            port=args.port,
            log_level="info",
            access_log=False,
        )
    )
    finished = threading.Event()
    stopping = threading.Event()
    stop_lock = threading.Lock()

    def arm_exit_deadline() -> bool:
        def enforce_deadline():
            try:
                terminate_all_subprocesses(timeout=0)
            finally:
                os._exit(0)

        with stop_lock:
            if stopping.is_set():
                return False
            stopping.set()
            # 正常退出会自然结束 daemon 定时器，也涵盖卡在解释器退出阶段的任务线程。
            deadline = threading.Timer(2.5, enforce_deadline)
            deadline.daemon = True
            deadline.start()
            return True

    def request_exit():
        arm_exit_deadline()
        server.should_exit = True

    def _trigger_emergency_shutdown(reason: str):
        if not arm_exit_deadline():
            return
        logger.info("桌面宿主已退出 (%s)", reason)
        get_model_download_manager().cancel_download()
        try:
            get_local_runner().shutdown_and_cancel()
        finally:
            server.should_exit = True
            terminate_all_subprocesses()

    def watch_stdin():
        try:
            if sys.stdin is not None:
                # 直接读取管道，避免退出时守护线程持有 BufferedReader 的锁。
                while os.read(sys.stdin.fileno(), 1):
                    pass
        except (OSError, ValueError):
            pass
        _trigger_emergency_shutdown("stdin_eof")

    def watch_parent():
        while not finished.wait(1.0):
            if not _parent_alive(args.parent_pid):
                _trigger_emergency_shutdown("parent_gone")
                return

    app.state.shutdown_callback = request_exit
    if not args.no_stdin_watchdog:
        threading.Thread(target=watch_stdin, name="bsc-stdin", daemon=True).start()
    if args.parent_pid is not None:
        threading.Thread(target=watch_parent, name="bsc-parent", daemon=True).start()
    try:
        server.run()
    finally:
        finished.set()
        reset_db_engine()


if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
