from celery import Celery
from celery.signals import worker_ready

from app.config import get_settings

settings = get_settings()

celery_app = Celery(
    "bililive_singing_clipper",
    broker=settings.redis_url,
    backend=settings.redis_url,
    include=["app.workers.tasks"],
)

celery_app.conf.update(
    task_serializer="json",
    result_serializer="json",
    accept_content=["json"],
    timezone="UTC",
    enable_utc=True,
    task_acks_late=True,
    worker_prefetch_multiplier=1,
    task_routes={
        "app.workers.tasks.probe_source_file_task": {"queue": "media"},
        "app.workers.tasks.generate_waveform_task": {"queue": "media"},
        "app.workers.tasks.run_ai_analysis_task": {"queue": "ai"},
        "app.workers.tasks.run_export_job_task": {"queue": "media"},
    },
)


@worker_ready.connect
def _recover_on_worker_ready(**_kwargs) -> None:
    """Coordinate across worker containers with a short Redis lock to recover tasks once."""
    import redis

    from app.db.session import get_session_factory
    from app.services.recovery import recover_interrupted_tasks

    cfg = get_settings()
    try:
        client = redis.Redis.from_url(cfg.redis_url, socket_connect_timeout=2.0)
        acquired = client.set("bsc:startup_recovery_lock", "1", nx=True, ex=30)
        if not acquired:
            return
    except Exception:
        return

    session = get_session_factory()()
    try:
        recover_interrupted_tasks(session, cfg, dispatch=True)
    finally:
        session.close()
