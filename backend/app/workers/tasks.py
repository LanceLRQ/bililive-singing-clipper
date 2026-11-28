from app.config import get_settings
from app.db.session import get_session_factory
from app.services.project_service import probe_source_file
from app.services.settings_service import get_validated_recording_dir
from app.workers.celery_app import celery_app


@celery_app.task(name="app.workers.tasks.probe_source_file_task")
def probe_source_file_task(relative_path: str) -> dict:
    """Background task to probe media metadata and sampled hash."""
    settings = get_settings()
    session = get_session_factory()()
    try:
        recording_dir = get_validated_recording_dir(session, settings)
        sf = probe_source_file(
            session,
            recording_dir,
            settings.recording_roots,
            relative_path,
            compute_hash=True,
        )
        return {
            "source_file_id": sf.id,
            "relative_path": sf.relative_path,
            "duration_ms": sf.duration_ms,
        }
    finally:
        session.close()
