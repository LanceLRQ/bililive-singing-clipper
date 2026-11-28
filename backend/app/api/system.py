from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_admin
from app.config import Settings, get_settings
from app.db.models import AnalysisRun, ExportJob, User
from app.db.session import get_db
from app.schemas import (
    DirectorySettingsPayload,
    DownloadModelsRequest,
    ModelsStatusResponse,
    SystemStatusOut,
)
from app.services.local_runner import get_existing_local_runner, get_local_runner
from app.services.media_probe import (
    detect_compute_capabilities,
    get_torch_runtime,
    read_ai_worker_telemetry,
)
from app.services.model_manager import get_model_download_manager
from app.services.recovery import recover_interrupted_tasks
from app.services.settings_service import get_app_settings, update_app_settings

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

    caps = detect_compute_capabilities(settings)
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
        ffmpeg_path=caps.get("ffmpeg_path") if settings.desktop_mode else None,
        ffprobe_path=caps.get("ffprobe_path") if settings.desktop_mode else None,
        gpu_available=gpu_available,
        gpus=gpus,
        active_compute_device=active_compute_device,
    )


def _models_status(db: Session, settings: Settings) -> dict:
    app_cfg = get_app_settings(db, settings)
    result = get_model_download_manager().get_status_snapshot(
        model_cache_dir=settings.model_cache_dir,
        bundled_models_dir=settings.bundled_models_dir,
        hf_endpoint=app_cfg.get("hf_endpoint") or settings.hf_endpoint,
        ai_runtime_available=get_torch_runtime() is not None,
    )
    if not settings.desktop_mode:
        for model in result["models"]:
            model["local_path"] = None
    return result


@router.get("/system/models", response_model=ModelsStatusResponse)
def models_status(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    return _models_status(db, settings)


@router.post("/system/models/download", response_model=ModelsStatusResponse)
def download_models(
    payload: DownloadModelsRequest,
    admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    if get_torch_runtime() is None:
        try:
            from huggingface_hub import snapshot_download  # noqa: F401
        except (ImportError, OSError) as exc:
            raise HTTPException(400, "当前为轻量版或缺少 AI 运行库，无法下载模型") from exc

    if payload.hf_endpoint is None:
        app_cfg = get_app_settings(db, settings)
    else:
        app_cfg = update_app_settings(
            db, settings, DirectorySettingsPayload(hf_endpoint=payload.hf_endpoint), admin.id,
        )
    try:
        get_model_download_manager().start_download(
            payload.model_keys,
            model_cache_dir=settings.model_cache_dir,
            bundled_models_dir=settings.bundled_models_dir,
            hf_endpoint=app_cfg.get("hf_endpoint") or settings.hf_endpoint,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return _models_status(db, settings)


@router.post("/system/models/cancel", response_model=ModelsStatusResponse)
def cancel_model_download(
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    get_model_download_manager().cancel_download()
    return _models_status(db, settings)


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
        get_model_download_manager().cancel_download()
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
