import redis
from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_admin
from app.config import Settings, get_settings
from app.db.models import User
from app.db.session import get_db
from app.schemas import SystemStatusOut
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
    try:
        client = redis.Redis.from_url(settings.redis_url, socket_connect_timeout=1.0)
        redis_ok = bool(client.ping())
    except Exception:
        redis_ok = False

    caps = detect_compute_capabilities()
    gpu_available = bool(caps["gpu_available"])
    gpus = list(caps["gpus"])
    active_compute_device = str(caps["active_compute_device"])

    if redis_ok and not gpu_available:
        worker_caps = read_ai_worker_telemetry(settings.redis_url)
        if worker_caps is not None:
            gpu_available = bool(worker_caps.get("gpu_available", False))
            gpus = list(worker_caps.get("gpus") or [])
            active_compute_device = str(
                worker_caps.get("active_compute_device") or ("cuda" if gpu_available else "cpu")
            )

    return SystemStatusOut(
        app_name=settings.app_name,
        db_ok=db_ok,
        redis_ok=redis_ok,
        ffmpeg_available=caps["ffmpeg_available"],
        ffprobe_available=caps["ffprobe_available"],
        ffmpeg_version=caps["ffmpeg_version"],
        gpu_available=gpu_available,
        gpus=gpus,
        active_compute_device=active_compute_device,
    )


@router.post("/system/recover-tasks")
def trigger_task_recovery(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    return recover_interrupted_tasks(db, settings, dispatch=True)
