import logging
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import (
    AnalysisRun,
    ExportJob,
    Project,
    ProjectStatus,
    TaskLog,
)

logger = logging.getLogger(__name__)


INTERRUPTED_MESSAGE = "应用上次异常退出，任务已中断；已有断点或已完成片段已保留"


def mark_interrupted_desktop_tasks_failed(db: Session) -> dict:
    interrupted = ("queued", "running")
    now = datetime.now(UTC)
    for run in db.scalars(select(AnalysisRun).where(AnalysisRun.status.in_(interrupted))):
        run.status = "failed"
        run.error_message = INTERRUPTED_MESSAGE
        run.finished_at = now
        run.project.status = ProjectStatus.ANALYSIS_FAILED.value
        db.add(
            TaskLog(
                task_type="recovery",
                project_id=run.project_id,
                analysis_run_id=run.id,
                level="warning",
                message=INTERRUPTED_MESSAGE,
            )
        )
    for job in db.scalars(select(ExportJob).where(ExportJob.status.in_(interrupted))):
        job.status = "failed"
        job.error_message = INTERRUPTED_MESSAGE
        job.finished_at = now
        job.project.status = ProjectStatus.EXPORT_FAILED.value
        for file in job.export_files:
            if file.status in interrupted:
                file.status = "failed"
                file.error_message = INTERRUPTED_MESSAGE
        job.failed_items = sum(file.status == "failed" for file in job.export_files)
        db.add(
            TaskLog(
                task_type="recovery",
                project_id=job.project_id,
                export_job_id=job.id,
                level="warning",
                message=INTERRUPTED_MESSAGE,
            )
        )
    db.commit()
    return {"recovered_analysis_runs": [], "recovered_export_jobs": [], "dispatched": False}


def recover_interrupted_tasks(
    db: Session,
    _settings: Settings,
    *,
    dispatch: bool = True,
    include_exports: bool = True,
) -> dict:
    """Recover interrupted AI analysis and user-confirmed export tasks after a restart.

    - Preserves `checkpoint_json` on AnalysisRuns so chunked inference resumes from where
      it stopped.
    - Never runs or queues ExportJobs unless `confirmed_by_user` is True.
    - Preserves already completed ExportFiles so only remaining segments run.
    """
    recovered_analysis_ids: list[int] = []
    recovered_export_ids: list[int] = []

    if _settings.desktop_mode and not dispatch:
        return mark_interrupted_desktop_tasks_failed(db)

    runner = None
    if _settings.task_executor == "local" and dispatch:
        from app.services.local_runner import get_local_runner

        runner = get_local_runner()

    run_filter = AnalysisRun.status.in_(("running", "queued"))
    job_filter = ExportJob.status.in_(("running", "queued"))
    if _settings.desktop_mode and dispatch:
        run_filter |= (AnalysisRun.status == "failed") & (
            AnalysisRun.error_message == INTERRUPTED_MESSAGE
        )
        job_filter |= (ExportJob.status == "failed") & (
            ExportJob.error_message == INTERRUPTED_MESSAGE
        )
    for run in db.scalars(select(AnalysisRun).where(run_filter)):
        if runner and runner.is_active("analysis", run.id):
            continue
        run.finished_at = None
        run.error_message = None
        was_running = run.status == "running"
        run.status = "queued"
        project = db.get(Project, run.project_id)
        if project is not None:
            project.status = ProjectStatus.QUEUED_ANALYSIS.value
        if was_running:
            db.add(
                TaskLog(
                    task_type="recovery",
                    project_id=run.project_id,
                    analysis_run_id=run.id,
                    level="warning",
                    message=(
                        f"服务重启恢复：识别任务 v{run.version} 从分块 "
                        f"{run.current_chunk}/{run.total_chunks} 重新排队"
                    ),
                )
            )
        recovered_analysis_ids.append(run.id)

    jobs = select(ExportJob).where(job_filter, ExportJob.confirmed_by_user.is_(True))
    for job in db.scalars(jobs) if include_exports else ():
        if runner and runner.is_active("export", job.id):
            continue
        was_running = job.status == "running"
        job.status = "queued"
        job.finished_at = None
        job.error_message = None
        for file in job.export_files:
            if file.status == "running" or (
                file.status == "failed" and file.error_message == INTERRUPTED_MESSAGE
            ):
                file.status = "queued"
                file.error_message = None
        job.failed_items = sum(file.status == "failed" for file in job.export_files)
        project = db.get(Project, job.project_id)
        if project is not None:
            project.status = ProjectStatus.QUEUED_EXPORT.value
        if was_running:
            db.add(
                TaskLog(
                    task_type="recovery",
                    project_id=job.project_id,
                    export_job_id=job.id,
                    level="warning",
                    message=f"服务重启恢复：导出任务 #{job.id} 重新排队剩余片段",
                )
            )
        recovered_export_ids.append(job.id)

    db.commit()

    dispatched = False
    if dispatch and (recovered_analysis_ids or recovered_export_ids):
        if runner is not None:
            submit_analysis = runner.submit_analysis
            submit_export = runner.submit_export
        else:
            from app.workers.tasks import run_ai_analysis_task, run_export_job_task

            submit_analysis = run_ai_analysis_task.delay
            submit_export = run_export_job_task.delay

        try:
            for run_id in recovered_analysis_ids:
                submit_analysis(run_id)
            for job_id in recovered_export_ids:
                submit_export(job_id)
            dispatched = True
        except Exception as exc:
            logger.warning("Failed to dispatch recovered tasks: %s", exc)

    return {
        "recovered_analysis_runs": recovered_analysis_ids,
        "recovered_export_jobs": recovered_export_ids,
        "dispatched": dispatched,
    }
