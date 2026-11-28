from celery import Celery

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
