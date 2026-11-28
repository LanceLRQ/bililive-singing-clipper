import logging
import threading
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy.orm import Session, sessionmaker

from app.config import Settings, get_settings
from app.db.models import AnalysisRun, ExportJob, ProjectStatus, TaskLog
from app.db.session import get_session_factory

logger = logging.getLogger(__name__)
_SHUTDOWN_EVENT = threading.Event()
_runner_lock = threading.Lock()


def is_shutting_down() -> bool:
    return _SHUTDOWN_EVENT.is_set()


class LocalTaskRunner:
    def __init__(
        self, settings: Settings | None = None, session_factory: sessionmaker[Session] | None = None
    ):
        self.ai_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="bsc-ai")
        self.media_executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bsc-media")
        self._settings = settings
        self._session_factory = session_factory
        self._condition = threading.Condition()
        self._closed = False
        self._active_analysis_ids: set[int] = set()
        self._active_export_ids: set[int] = set()
        self._active_waveform_ids: set[int] = set()
        self._tasks: dict[tuple[str, int], tuple[str, Future]] = {}

    @property
    def active_waveform_count(self) -> int:
        with self._condition:
            return len(self._active_waveform_ids)

    def is_active(self, kind: str, record_id: int) -> bool:
        with self._condition:
            return (kind, record_id) in self._tasks

    def submit_analysis(self, run_id: int) -> str:
        task_id, _ = self._submit("analysis", run_id, self._active_analysis_ids, self.ai_executor)
        return task_id

    def submit_export(self, job_id: int) -> str:
        task_id, _ = self._submit("export", job_id, self._active_export_ids, self.media_executor)
        return task_id

    def submit_waveform(self, project_id: int) -> str:
        task_id, _ = self._queue_waveform(project_id)
        return task_id

    def wait_for_waveform(self, project_id: int) -> dict:
        _, future = self._queue_waveform(project_id)
        return future.result()

    def _queue_waveform(self, project_id: int) -> tuple[str, Future]:
        return self._submit("waveform", project_id, self._active_waveform_ids, self.media_executor)

    def _submit(
        self, kind: str, record_id: int, active_ids: set[int], executor: ThreadPoolExecutor
    ) -> tuple[str, Future]:
        key = (kind, record_id)

        def finished(future):
            try:
                if future.cancelled() and kind != "waveform":
                    self._cancel_queued(kind, record_id)
            finally:
                with self._condition:
                    active_ids.remove(record_id)
                    del self._tasks[key]
                    self._condition.notify_all()

        with self._condition:
            if self._closed or is_shutting_down():
                raise RuntimeError("应用正在关闭")
            if key in self._tasks:
                return self._tasks[key]
            task_id = f"local-{kind}-{record_id}-{uuid4().hex}"
            future = executor.submit(self._run, kind, record_id, task_id)
            self._tasks[key] = (task_id, future)
            active_ids.add(record_id)
            future.add_done_callback(finished)
            return task_id, future

    def _cancel_queued(self, kind: str, record_id: int) -> None:
        from app.services.export_service import cancel_export_job

        factory = self._session_factory or get_session_factory()
        with factory() as db:
            if kind == "export":
                cancel_export_job(db, record_id, redis_url=None)
            else:
                run = db.get(AnalysisRun, record_id)
                if run and run.status == "queued":
                    run.status = "cancelled"
                    run.finished_at = datetime.now(UTC)
                    project = run.project
                    project.status = (
                        ProjectStatus.ANALYZED.value
                        if project.active_analysis_run_id
                        else ProjectStatus.UNANALYZED.value
                    )
                    db.commit()

    def _run(self, kind: str, record_id: int, task_id: str) -> dict | None:
        from app.services.analysis_service import execute_analysis_run
        from app.services.export_service import execute_export_job
        from app.services.project_service import generate_project_waveform

        settings = self._settings or get_settings()
        factory = self._session_factory or get_session_factory()
        with factory() as db:
            try:
                if kind == "analysis":
                    execute_analysis_run(db, settings, record_id)
                elif kind == "export":
                    execute_export_job(db, settings, record_id)
                else:
                    return generate_project_waveform(db, settings, record_id, task_id)
            except Exception as exc:
                logger.exception("本地任务执行失败 %s", task_id)
                # 波形服务已记录错误。其他服务也可能在读取源文件时提前失败。
                if kind == "waveform":
                    raise
                db.rollback()
                run = db.get(AnalysisRun if kind == "analysis" else ExportJob, record_id)
                if run is None or run.status not in ("queued", "running"):
                    return
                run.status = "failed"
                run.error_message = str(exc)
                run.finished_at = datetime.now(UTC)
                if isinstance(run, ExportJob):
                    run.project.status = ProjectStatus.EXPORT_FAILED.value
                    for file in run.export_files:
                        if file.status in ("queued", "running"):
                            file.status = "failed"
                            file.error_message = str(exc)
                    run.failed_items = sum(f.status == "failed" for f in run.export_files)
                else:
                    run.project.status = ProjectStatus.ANALYSIS_FAILED.value
                db.add(
                    TaskLog(
                        task_type=kind,
                        project_id=run.project_id,
                        celery_task_id=task_id,
                        analysis_run_id=record_id if kind == "analysis" else None,
                        export_job_id=record_id if kind == "export" else None,
                        level="error",
                        message=str(exc),
                    )
                )
                db.commit()

    def shutdown_and_cancel(self, timeout: float = 4.0) -> None:
        from app.services.subprocess_registry import terminate_all_subprocesses

        with self._condition:
            if self._closed:
                return
            self._closed = True
            _SHUTDOWN_EVENT.set()
        self.ai_executor.shutdown(wait=False, cancel_futures=True)
        self.media_executor.shutdown(wait=False, cancel_futures=True)
        terminate_all_subprocesses(timeout=2.5)
        with self._condition:
            finished = self._condition.wait_for(lambda: not self._tasks, timeout=timeout)
        if finished:
            self.ai_executor.shutdown(wait=True)
            self.media_executor.shutdown(wait=True)


_runner: LocalTaskRunner | None = None


def get_existing_local_runner() -> LocalTaskRunner | None:
    with _runner_lock:
        return _runner


def get_local_runner(
    *, settings: Settings | None = None, session_factory: sessionmaker[Session] | None = None
) -> LocalTaskRunner:
    global _runner
    with _runner_lock:
        if _runner is None:
            _runner = LocalTaskRunner(settings, session_factory)
        return _runner


def reset_shutdown_event() -> None:
    global _runner
    with _runner_lock:
        if _runner is not None and _runner._closed:
            _runner = None
        _SHUTDOWN_EVENT.clear()
