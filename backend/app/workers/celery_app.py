import sys
import threading

from celery import Celery
from celery.signals import worker_ready

from app.config import get_settings
from app.services.media_probe import publish_ai_worker_telemetry

settings = get_settings()

_telemetry_started = False
_telemetry_lock = threading.Lock()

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


def _is_ai_worker(sender=None) -> bool:
    consumer = getattr(sender, "consumer", None)
    queues = getattr(consumer, "queues", None) or []
    for q in queues:
        if getattr(q, "name", None) == "ai":
            return True

    argv = sys.argv
    for idx, arg in enumerate(argv):
        if arg in ("-Q", "--queues") and idx + 1 < len(argv):
            if "ai" in {item.strip() for item in argv[idx + 1].split(",")}:
                return True
        elif arg.startswith("-Q=") or arg.startswith("--queues="):
            raw_val = arg.split("=", 1)[1]
            if "ai" in {item.strip() for item in raw_val.split(",")}:
                return True
    return False


def _start_ai_telemetry_heartbeat(redis_url: str) -> None:
    global _telemetry_started
    with _telemetry_lock:
        if _telemetry_started:
            return
        _telemetry_started = True

    def _loop() -> None:
        stop_event = threading.Event()
        while not stop_event.wait(15.0):
            publish_ai_worker_telemetry(redis_url, ttl_seconds=45)

    thread = threading.Thread(target=_loop, name="ai-gpu-telemetry", daemon=True)
    thread.start()


@worker_ready.connect
def _recover_on_worker_ready(sender=None, **_kwargs) -> None:
    """Publish AI GPU telemetry when serving `ai` queue and run startup recovery once."""
    import redis

    from app.db.session import get_session_factory
    from app.services.recovery import recover_interrupted_tasks

    cfg = get_settings()
    if cfg.effective_redis_url is None:
        return
    if _is_ai_worker(sender):
        publish_ai_worker_telemetry(cfg.effective_redis_url, ttl_seconds=45)
        _start_ai_telemetry_heartbeat(cfg.effective_redis_url)

    try:
        client = redis.Redis.from_url(cfg.effective_redis_url, socket_connect_timeout=2.0)
        acquired = client.set("bsc:startup_recovery_lock", "1", nx=True, ex=30)
        if not acquired:
            return
    except Exception:
        return

    session = get_session_factory()()
    try:
        recover_interrupted_tasks(session, cfg, dispatch=True, include_exports=False)
    finally:
        session.close()
