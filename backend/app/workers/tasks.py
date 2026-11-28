from app.config import get_settings
from app.db.models import Project, SourceFile, TaskLog
from app.db.session import get_session_factory
from app.security.path_guard import resolve_subpath
from app.services.project_service import probe_source_file
from app.services.settings_service import get_validated_recording_dir
from app.services.waveform import (
    DEFAULT_WINDOW_MS,
    extract_waveform_envelope,
    get_waveform_cache_path,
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


@celery_app.task(bind=True, name="app.workers.tasks.generate_waveform_task")
def generate_waveform_task(self, project_id: int) -> dict:
    """Background task to extract streaming audio waveform envelope."""
    settings = get_settings()
    session = get_session_factory()()
    try:
        row = (
            session.query(Project, SourceFile)
            .join(SourceFile, Project.source_file_id == SourceFile.id)
            .filter(Project.id == project_id)
            .first()
        )
        if row is None:
            return {"status": "not_found"}
        project, sf = row
        rec_dir = get_validated_recording_dir(session, settings)
        resolved, _ = resolve_subpath(
            rec_dir, sf.relative_path, settings.recording_roots, must_exist=True, require_file=True
        )
        stat = resolved.stat()
        cache_path = get_waveform_cache_path(settings.app_cache_dir, sf.id)
        data = extract_waveform_envelope(
            resolved,
            cache_path,
            window_ms=DEFAULT_WINDOW_MS,
            source_size=int(stat.st_size),
            source_mtime_ns=int(stat.st_mtime_ns),
        )
        sf.waveform_path = str(cache_path)
        session.add(
            TaskLog(
                task_type="waveform",
                celery_task_id=self.request.id,
                project_id=project.id,
                level="info",
                message=f"后台生成波形完成（{data['sample_count']} 个采样点）",
            )
        )
        session.commit()
        return {"status": "ready", "sample_count": data["sample_count"]}
    except Exception as exc:
        session.add(
            TaskLog(
                task_type="waveform",
                celery_task_id=self.request.id,
                project_id=project_id,
                level="error",
                message=str(exc),
            )
        )
        session.commit()
        raise
    finally:
        session.close()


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
