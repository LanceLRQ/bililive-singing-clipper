from app.config import get_settings
from app.db.session import get_session_factory
from app.services.project_service import generate_project_waveform, probe_source_file
from app.services.settings_service import (
    get_effective_recording_roots,
    get_validated_recording_dir,
)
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
            get_effective_recording_roots(session, settings, recording_dir),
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


@celery_app.task(bind=True, name="app.workers.tasks.generate_waveform_task")
def generate_waveform_task(self, project_id: int) -> dict:
    """Background task to extract streaming audio waveform envelope."""
    with get_session_factory()() as session:
        result = generate_project_waveform(session, get_settings(), project_id, self.request.id)
        if result["status"] == "ready":
            return {"status": "ready", "sample_count": result["sample_count"]}
        return result


@celery_app.task(bind=True, name="app.workers.tasks.run_ai_analysis_task")
def run_ai_analysis_task(self, analysis_run_id: int) -> dict:
    """Background task to run chunked AI singing voice detection."""
    from app.services.analysis_service import execute_analysis_run

    settings = get_settings()
    session = get_session_factory()()
    try:
        run = execute_analysis_run(session, settings, analysis_run_id)
        return {
            "analysis_run_id": run.id,
            "status": run.status,
            "device_used": run.device_used,
        }
    finally:
        session.close()


@celery_app.task(bind=True, name="app.workers.tasks.run_export_job_task")
def run_export_job_task(self, export_job_id: int) -> dict:
    """Background task to run user-confirmed FFmpeg batch exports."""
    from app.services.export_service import execute_export_job

    settings = get_settings()
    session = get_session_factory()()
    try:
        job = execute_export_job(session, settings, export_job_id)
        return {
            "export_job_id": job.id,
            "status": job.status,
            "completed_items": job.completed_items,
            "failed_items": job.failed_items,
        }
    finally:
        session.close()
