import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import (
    AnalysisRun,
    ExportFile,
    ExportJob,
    Project,
    ProjectStatus,
    TaskLog,
)

logger = logging.getLogger(__name__)


def recover_interrupted_tasks(
    db: Session,
    _settings: Settings,
    *,
    dispatch: bool = True,
) -> dict:
    """Recover interrupted AI analysis and user-confirmed export tasks after a restart.

    - Preserves `checkpoint_json` on AnalysisRuns so chunked inference resumes from where
      it stopped.
    - Never runs or queues ExportJobs unless `confirmed_by_user` is True.
    - Preserves already completed ExportFiles so only remaining segments run.
    """
    recovered_analysis_ids: list[int] = []
    recovered_export_ids: list[int] = []

    stale_runs = list(
        db.scalars(
            select(AnalysisRun).where(AnalysisRun.status.in_(("running", "queued")))
        ).all()
    )
    for run in stale_runs:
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

    stale_jobs = list(
        db.scalars(
            select(ExportJob).where(
                ExportJob.status.in_(("running", "queued")),
                ExportJob.confirmed_by_user.is_(True),
            )
        ).all()
    )
    for job in stale_jobs:
        was_running = job.status == "running"
        job.status = "queued"
        running_files = list(
            db.scalars(
                select(ExportFile).where(
                    ExportFile.export_job_id == job.id,
                    ExportFile.status == "running",
                )
            ).all()
        )
        for ef in running_files:
            ef.status = "queued"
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
        from app.workers.tasks import run_ai_analysis_task, run_export_job_task

        try:
            for run_id in recovered_analysis_ids:
                run_ai_analysis_task.delay(run_id)
            for job_id in recovered_export_ids:
                run_export_job_task.delay(job_id)
            dispatched = True
        except Exception as exc:
            logger.warning("Failed to dispatch recovered tasks to Celery: %s", exc)

    return {
        "recovered_analysis_runs": recovered_analysis_ids,
        "recovered_export_jobs": recovered_export_ids,
        "dispatched": dispatched,
    }
