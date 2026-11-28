from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_admin
from app.config import Settings, get_settings
from app.db.models import AnalysisRun, ExportJob, User
from app.db.session import get_db
from app.schemas import SystemStatusOut
from app.services.local_runner import get_existing_local_runner, get_local_runner
from app.services.media_probe import detect_compute_capabilities, read_ai_worker_telemetry
from app.services.recovery import recover_interrupted_tasks

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health")
def healthcheck() -> dict:
    return {"status": "ok"}


@router.get("/system/status", response_model=SystemStatusOut)
def system_status(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SystemStatusOut:
    db_ok = False
    try:
        db.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False

    redis_ok = False
    redis_url = settings.effective_redis_url
    if redis_url is not None:
        import redis

        try:
            client = redis.Redis.from_url(redis_url, socket_connect_timeout=1.0)
            redis_ok = bool(client.ping())
        except (redis.RedisError, ValueError, OSError):
            redis_ok = False

    caps = detect_compute_capabilities()
    gpu_available = bool(caps["gpu_available"])
    gpus = list(caps["gpus"])
    active_compute_device = str(caps["active_compute_device"])

    ai_runtime_available = bool(caps.get("ai_runtime_available"))
    if redis_ok and not gpu_available:
        worker_caps = read_ai_worker_telemetry(redis_url)
        if worker_caps is not None:
            ai_runtime_available |= bool(worker_caps.get("ai_runtime_available"))
            gpu_available = bool(worker_caps.get("gpu_available", False))
            gpus = list(worker_caps.get("gpus") or [])
            active_compute_device = str(
                worker_caps.get("active_compute_device") or ("cuda" if gpu_available else "cpu")
            )

    return SystemStatusOut(
        app_name=settings.app_name,
        desktop_mode=settings.desktop_mode,
        task_executor=settings.task_executor,
        ai_runtime_available=ai_runtime_available,
        db_ok=db_ok,
        redis_ok=redis_ok,
        ffmpeg_available=caps["ffmpeg_available"],
        ffprobe_available=caps["ffprobe_available"],
        ffmpeg_version=caps["ffmpeg_version"],
        gpu_available=gpu_available,
        gpus=gpus,
        active_compute_device=active_compute_device,
    )


@router.get("/system/active-tasks")
def active_tasks(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    active = ("queued", "running")
    analysis = db.scalar(
        select(func.count()).select_from(AnalysisRun).where(AnalysisRun.status.in_(active))
    )
    exports = db.scalar(
        select(func.count()).select_from(ExportJob).where(ExportJob.status.in_(active))
    )
    runner = get_existing_local_runner() if settings.task_executor == "local" else None
    waveforms = runner.active_waveform_count if runner else 0
    return {
        "analysis_active": analysis,
        "export_active": exports,
        "waveform_active": waveforms,
        "has_active_tasks": bool(analysis or exports or waveforms),
    }


def _require_desktop(settings: Settings = Depends(get_settings)) -> None:
    if not settings.desktop_mode:
        raise HTTPException(status_code=403, detail="仅桌面模式支持关闭应用")


@router.post("/system/shutdown", dependencies=[Depends(_require_desktop)])
def shutdown(
    request: Request,
    background_tasks: BackgroundTasks,
    _admin: User = Depends(require_admin),
) -> dict:
    callback = getattr(request.app.state, "shutdown_callback", None)

    def stop():
        try:
            get_local_runner().shutdown_and_cancel()
        finally:
            if callback is not None:
                callback()

    background_tasks.add_task(stop)
    return {"shutting_down": True}


@router.post("/system/recover-tasks")
def trigger_task_recovery(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    return recover_interrupted_tasks(db, settings, dispatch=True)
