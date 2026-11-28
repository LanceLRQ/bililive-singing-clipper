from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.ai.pipeline import (
    AnalysisCancelledError,
    run_chunked_analysis,
)
from app.ai.postprocess import build_dense_singing_clusters
from app.config import Settings
from app.db.models import (
    AnalysisRun,
    DetectionSegment,
    EditSegment,
    Project,
    ProjectStatus,
    SegmentLabel,
    SourceFile,
    TaskLog,
)
from app.schemas import (
    AnalysisCompareResponse,
    AnalysisCompareSummary,
    AnalysisRunOut,
    DetectionSegmentOut,
)
from app.security.path_guard import resolve_subpath
from app.services.local_runner import get_local_runner, is_shutting_down
from app.services.media_probe import compute_sampled_hash, publish_ai_worker_telemetry
from app.services.settings_service import (
    get_app_settings,
    get_effective_recording_roots,
    get_validated_recording_dir,
)


def to_analysis_run_out(run: AnalysisRun) -> AnalysisRunOut:
    return AnalysisRunOut(
        id=run.id,
        version=run.version,
        model_profile=run.model_profile,
        model_names=list(run.model_names or []),
        device_used=run.device_used,
        status=run.status,
        progress=run.progress,
        current_chunk=run.current_chunk,
        total_chunks=run.total_chunks,
        summary_json=run.summary_json,
        error_message=run.error_message,
        started_at=run.started_at,
        finished_at=run.finished_at,
        created_at=run.created_at,
    )


def check_source_cache_freshness(
    db: Session,
    project: Project,
    sf: SourceFile,
    resolved_path: Path,
    *,
    verify_hash: bool = False,
) -> bool:
    """Return True if file matches stored metadata/hash; mark stale reason otherwise."""
    stat = resolved_path.stat()
    size_changed = sf.file_size != int(stat.st_size)
    mtime_changed = sf.mtime_ns != int(stat.st_mtime_ns)

    if size_changed or mtime_changed:
        sf.file_size = int(stat.st_size)
        sf.mtime_ns = int(stat.st_mtime_ns)
        if project.active_analysis_run_id is not None:
            project.cache_stale_reason = (
                "检测到源文件大小或修改时间已变更，旧识别缓存可能已失效，请按需触发「重新识别」。"
            )
            db.commit()
        return False

    if verify_hash and sf.sampled_hash:
        digest, algo = compute_sampled_hash(resolved_path)
        if digest != sf.sampled_hash:
            sf.sampled_hash = digest
            sf.hash_algorithm = algo
            if project.active_analysis_run_id is not None:
                project.cache_stale_reason = (
                    "检测到源文件内容指纹发生变化，旧识别缓存可能已失效。"
                )
                db.commit()
            return False

    return project.cache_stale_reason is None


def resolve_auto_clip_bounds(
    db: Session,
    settings: Settings | None,
    min_duration_sec: int | None = None,
    max_duration_sec: int | None = None,
) -> tuple[int, int]:
    """Resolve `(min_duration_sec, max_duration_sec)` from overrides or persisted settings."""
    if settings is not None:
        app_cfg = get_app_settings(db, settings)
        default_min = int(
            app_cfg.get("auto_clip_min_duration_sec", settings.auto_clip_min_duration_sec)
        )
        default_max = int(
            app_cfg.get("auto_clip_max_duration_sec", settings.auto_clip_max_duration_sec)
        )
    else:
        default_min = 120
        default_max = 300
    min_sec = int(min_duration_sec if min_duration_sec is not None else default_min)
    max_sec = int(max_duration_sec if max_duration_sec is not None else default_max)
    if max_sec < min_sec:
        raise ValueError("自动剪辑最大时长不能小于最小时长")
    return min_sec, max_sec


def _populate_edit_segments_from_detections(
    db: Session,
    project: Project,
    detections: list[DetectionSegment],
    user_id: int | None = None,
    *,
    min_duration_sec: int = 120,
    max_duration_sec: int = 300,
) -> int:
    """Populate Layer B clip regions from dense singing clusters in Layer A detections."""
    clusters = build_dense_singing_clusters(
        detections,
        min_cluster_span_ms=min_duration_sec * 1000,
        max_cluster_span_ms=max_duration_sec * 1000,
    )
    for order, cluster in enumerate(clusters, start=1):
        prefix = (
            "清唱片段"
            if cluster.label == SegmentLabel.SINGING_ACAPELLA.value
            else "歌曲片段"
        )
        db.add(
            EditSegment(
                project_id=project.id,
                source_detection_id=cluster.anchor_detection_id,
                sort_order=order,
                title=f"{prefix} {order:02d}",
                start_ms=cluster.start_ms,
                end_ms=cluster.end_ms,
                label=cluster.label,
                is_manually_modified=False,
                is_confirmed=False,
                is_false_positive=False,
                updated_by=user_id,
            )
        )
    return len(clusters)


def execute_analysis_run(
    db: Session,
    settings: Settings,
    run_id: int,
    *,
    smad_adapter=None,
    ast_adapter=None,
    pcm_extractor=None,
) -> AnalysisRun:
    """Run chunked AI analysis for a queued/resumed AnalysisRun.

    Strict invariant: NEVER creates ExportJob or launches FFmpeg export.
    """
    run = db.get(AnalysisRun, run_id)
    if run is None:
        raise ValueError(f"AnalysisRun {run_id} not found")
    if run.status in ("completed", "cancelled"):
        return run

    project = db.get(Project, run.project_id)
    if project is None:
        raise ValueError(f"Project {run.project_id} not found")
    sf = db.get(SourceFile, project.source_file_id)
    if sf is None:
        raise ValueError(f"SourceFile {project.source_file_id} not found")

    rec_dir = get_validated_recording_dir(db, settings)
    resolved_path, _ = resolve_subpath(
        rec_dir, sf.relative_path, get_effective_recording_roots(db, settings, rec_dir),
        must_exist=True, require_file=True,
    )

    if not sf.sampled_hash:
        digest, algo = compute_sampled_hash(resolved_path)
        sf.sampled_hash = digest
        sf.hash_algorithm = algo

    stat = resolved_path.stat()
    sf.file_size = int(stat.st_size)
    sf.mtime_ns = int(stat.st_mtime_ns)
    run.source_hash_snapshot = sf.sampled_hash
    run.status = "running"
    run.started_at = run.started_at or datetime.now(UTC)
    run.error_message = None
    project.status = ProjectStatus.ANALYZING.value

    db.add(
        TaskLog(
            task_type="analysis",
            project_id=project.id,
            analysis_run_id=run.id,
            level="info",
            message=f"开始 AI 识别（版本 v{run.version}，模式 {run.model_profile}）",
        )
    )
    db.commit()

    app_cfg = get_app_settings(db, settings)
    device_pref = str(app_cfg.get("ai_device_preference") or settings.ai_device)

    def _on_chunk_progress(completed: int, total: int, checkpoint_data: dict) -> None:
        db.refresh(run)
        if run.status == "cancelled" or is_shutting_down():
            raise AnalysisCancelledError("Analysis cancelled")
        run.current_chunk = completed
        run.total_chunks = total
        run.progress = round(completed / max(1, total), 4)
        run.checkpoint_json = checkpoint_data
        db.commit()

    def _is_cancelled() -> bool:
        db.refresh(run)
        return run.status == "cancelled" or is_shutting_down()

    try:
        publish_ai_worker_telemetry(settings.effective_redis_url)
        kwargs: dict = {
            "duration_ms": sf.duration_ms,
            "model_profile": run.model_profile,
            "device_preference": run.device_used or device_pref,
            "model_cache_dir": settings.model_cache_dir,
            "hf_endpoint": app_cfg.get("hf_endpoint") or settings.hf_endpoint,
            "bundled_models_dir": settings.bundled_models_dir,
            "checkpoint": run.checkpoint_json,
            "on_chunk_progress": _on_chunk_progress,
            "is_cancelled": _is_cancelled,
            "smad_adapter": smad_adapter,
            "ast_adapter": ast_adapter,
        }
        if pcm_extractor is not None:
            kwargs["pcm_extractor"] = pcm_extractor

        try:
            result = run_chunked_analysis(resolved_path, **kwargs)
        finally:
            publish_ai_worker_telemetry(settings.effective_redis_url)
    except AnalysisCancelledError:
        run.status = "cancelled"
        run.finished_at = datetime.now(UTC)
        if project.active_analysis_run_id:
            project.status = ProjectStatus.ANALYZED.value
        else:
            project.status = ProjectStatus.UNANALYZED.value
        db.add(
            TaskLog(
                task_type="analysis",
                project_id=project.id,
                analysis_run_id=run.id,
                level="warning",
                message=f"AI 识别任务 v{run.version} 已取消",
            )
        )
        db.commit()
        return run
    except Exception as exc:
        run.status = "failed"
        run.error_message = str(exc)
        run.finished_at = datetime.now(UTC)
        project.status = ProjectStatus.ANALYSIS_FAILED.value
        db.add(
            TaskLog(
                task_type="analysis",
                project_id=project.id,
                analysis_run_id=run.id,
                level="error",
                message=f"AI 识别失败：{exc}",
            )
        )
        db.commit()
        raise

    # Persist immutable Layer A DetectionSegments for this version.
    db_segments: list[DetectionSegment] = []
    for idx, draft in enumerate(result.segments):
        seg = DetectionSegment(
            analysis_run_id=run.id,
            project_id=project.id,
            segment_index=idx,
            start_ms=draft.start_ms,
            end_ms=draft.end_ms,
            label=draft.label,
            confidence=draft.confidence,
            model_name=draft.model_name,
            needs_review=draft.needs_review,
            raw_scores_json=draft.raw_scores,
        )
        db.add(seg)
        db_segments.append(seg)
    db.flush()

    existing_edit_count = int(
        db.scalar(select(func.count(EditSegment.id)).where(EditSegment.project_id == project.id))
        or 0
    )
    if existing_edit_count == 0:
        min_sec, max_sec = resolve_auto_clip_bounds(db, settings)
        _populate_edit_segments_from_detections(
            db,
            project,
            db_segments,
            min_duration_sec=min_sec,
            max_duration_sec=max_sec,
        )

    now = datetime.now(UTC)
    run.status = "completed"
    run.progress = 1.0
    run.total_chunks = result.total_chunks
    run.current_chunk = result.total_chunks
    run.model_names = result.model_names
    run.device_used = result.device_used
    run.summary_json = result.summary
    run.checkpoint_json = None
    run.finished_at = now

    project.active_analysis_run_id = run.id
    project.last_analyzed_at = now
    project.cache_stale_reason = None
    if project.status in (
        ProjectStatus.UNANALYZED.value,
        ProjectStatus.QUEUED_ANALYSIS.value,
        ProjectStatus.ANALYZING.value,
        ProjectStatus.ANALYSIS_FAILED.value,
    ):
        project.status = ProjectStatus.ANALYZED.value

    db.add(
        TaskLog(
            task_type="analysis",
            project_id=project.id,
            analysis_run_id=run.id,
            level="info",
            message=(
                f"AI 识别完成（v{run.version}，设备 {result.device_used}，"
                f"候选唱歌 {result.summary.get('singing_candidates', 0)} 段）"
            ),
        )
    )
    db.commit()
    db.refresh(run)
    return run


def start_project_analysis(
    db: Session,
    settings: Settings,
    project_id: int,
    *,
    force_reanalyze: bool = False,
    model_profile: str | None = None,
    device_preference: str | None = None,
    run_inline: bool = False,
    smad_adapter=None,
    ast_adapter=None,
    pcm_extractor=None,
) -> tuple[AnalysisRun, bool, str]:
    """Queue or reuse cached AI analysis for a project.

    Returns `(run, reused_cache, message)`.
    """
    project = db.get(Project, project_id)
    if project is None:
        raise ValueError("Project not found")
    sf = db.get(SourceFile, project.source_file_id)
    if sf is None:
        raise ValueError("SourceFile not found")

    rec_dir = get_validated_recording_dir(db, settings)
    resolved_path, _ = resolve_subpath(
        rec_dir, sf.relative_path, get_effective_recording_roots(db, settings, rec_dir),
        must_exist=True, require_file=True,
    )

    in_flight = db.scalar(
        select(AnalysisRun)
        .where(
            AnalysisRun.project_id == project.id,
            AnalysisRun.status.in_(("queued", "running")),
        )
        .order_by(AnalysisRun.version.desc())
        .limit(1)
    )
    if in_flight is not None:
        return in_flight, False, f"项目已有正在队列或运行中的识别任务（v{in_flight.version}）"

    fresh = check_source_cache_freshness(db, project, sf, resolved_path, verify_hash=False)
    if not force_reanalyze and project.active_analysis_run_id is not None and fresh:
        active_run = db.get(AnalysisRun, project.active_analysis_run_id)
        if active_run is not None and active_run.status == "completed":
            return (
                active_run,
                True,
                f"复用已缓存的识别结果（v{active_run.version}），未重新执行 AI 模型",
            )

    app_cfg = get_app_settings(db, settings)
    chosen_profile = model_profile or str(
        app_cfg.get("ai_model_profile") or settings.ai_model_profile
    )
    chosen_device = device_preference or str(
        app_cfg.get("ai_device_preference") or settings.ai_device
    )

    max_ver = int(
        db.scalar(
            select(func.coalesce(func.max(AnalysisRun.version), 0)).where(
                AnalysisRun.project_id == project.id
            )
        )
        or 0
    )

    run = AnalysisRun(
        project_id=project.id,
        version=max_ver + 1,
        model_profile=chosen_profile,
        model_names=[],
        device_used=chosen_device,
        status="queued",
        progress=0.0,
    )
    db.add(run)
    project.status = ProjectStatus.QUEUED_ANALYSIS.value
    db.add(
        TaskLog(
            task_type="analysis",
            project_id=project.id,
            level="info",
            message=f"已创建识别任务 v{run.version}（模式：{chosen_profile}）",
        )
    )
    db.commit()
    db.refresh(run)

    if run_inline:
        run = execute_analysis_run(
            db,
            settings,
            run.id,
            smad_adapter=smad_adapter,
            ast_adapter=ast_adapter,
            pcm_extractor=pcm_extractor,
        )
        return run, False, f"已完成 AI 识别（v{run.version}）"

    if settings.task_executor == "local":
        task_id = get_local_runner().submit_analysis(run.id)
        queue = "本地异步队列"
    else:
        from app.workers.tasks import run_ai_analysis_task

        task_id = run_ai_analysis_task.delay(run.id).id
        queue = "AI Worker"
    db.add(
        TaskLog(
            task_type="analysis",
            celery_task_id=task_id,
            project_id=project.id,
            analysis_run_id=run.id,
            level="info",
            message=f"识别任务 v{run.version} 已入队 {queue}",
        )
    )
    db.commit()
    return run, False, f"已排队执行 AI 识别（v{run.version}）"


def _summarize_run(run: AnalysisRun, segs: list[DetectionSegment]) -> AnalysisCompareSummary:
    singing_count = sum(1 for s in segs if s.label == SegmentLabel.SINGING.value)
    acapella_count = sum(1 for s in segs if s.label == SegmentLabel.SINGING_ACAPELLA.value)
    unknown_review = sum(
        1 for s in segs if s.label == SegmentLabel.UNKNOWN.value and s.needs_review
    )
    singing_ms = sum(
        s.end_ms - s.start_ms
        for s in segs
        if s.label in (SegmentLabel.SINGING.value, SegmentLabel.SINGING_ACAPELLA.value)
    )
    return AnalysisCompareSummary(
        run_id=run.id,
        version=run.version,
        model_profile=run.model_profile,
        singing_count=singing_count,
        acapella_count=acapella_count,
        unknown_review_count=unknown_review,
        singing_duration_ms=singing_ms,
        created_at=run.created_at,
    )


def compare_analysis_runs(
    db: Session, project_id: int, base_run_id: int, target_run_id: int
) -> AnalysisCompareResponse:
    base_run = db.get(AnalysisRun, base_run_id)
    target_run = db.get(AnalysisRun, target_run_id)
    if (
        base_run is None
        or target_run is None
        or base_run.project_id != project_id
        or target_run.project_id != project_id
    ):
        raise ValueError("Analysis run not found for this project")

    base_segs = list(
        db.scalars(
            select(DetectionSegment)
            .where(DetectionSegment.analysis_run_id == base_run.id)
            .order_by(DetectionSegment.segment_index.asc())
        ).all()
    )
    target_segs = list(
        db.scalars(
            select(DetectionSegment)
            .where(DetectionSegment.analysis_run_id == target_run.id)
            .order_by(DetectionSegment.segment_index.asc())
        ).all()
    )

    base_sum = _summarize_run(base_run, base_segs)
    target_sum = _summarize_run(target_run, target_segs)

    def _to_out(seg: DetectionSegment) -> DetectionSegmentOut:
        return DetectionSegmentOut(
            id=seg.id,
            segment_index=seg.segment_index,
            start_ms=seg.start_ms,
            end_ms=seg.end_ms,
            label=seg.label,
            confidence=seg.confidence,
            model_name=seg.model_name,
            needs_review=seg.needs_review,
        )

    return AnalysisCompareResponse(
        base=base_sum,
        target=target_sum,
        base_segments=[_to_out(s) for s in base_segs],
        target_segments=[_to_out(s) for s in target_segs],
        delta_singing_count=(
            (target_sum.singing_count + target_sum.acapella_count)
            - (base_sum.singing_count + base_sum.acapella_count)
        ),
        delta_singing_duration_ms=(
            target_sum.singing_duration_ms - base_sum.singing_duration_ms
        ),
    )


def restore_edits_from_run(
    db: Session,
    project_id: int,
    run_id: int,
    user_id: int,
    *,
    settings: Settings | None = None,
    min_duration_sec: int | None = None,
    max_duration_sec: int | None = None,
) -> int:
    """Explicitly replace Layer B edit segments from a chosen Layer A analysis version."""
    min_sec, max_sec = resolve_auto_clip_bounds(
        db,
        settings,
        min_duration_sec=min_duration_sec,
        max_duration_sec=max_duration_sec,
    )
    project = db.get(Project, project_id)
    run = db.get(AnalysisRun, run_id)
    if project is None or run is None or run.project_id != project_id:
        raise ValueError("Analysis run not found")

    detections = list(
        db.scalars(
            select(DetectionSegment)
            .where(DetectionSegment.analysis_run_id == run.id)
            .order_by(DetectionSegment.segment_index.asc())
        ).all()
    )

    db.query(EditSegment).filter(EditSegment.project_id == project.id).delete()
    created = _populate_edit_segments_from_detections(
        db,
        project,
        detections,
        user_id=user_id,
        min_duration_sec=min_sec,
        max_duration_sec=max_sec,
    )
    project.active_analysis_run_id = run.id
    project.status = ProjectStatus.ANALYZED.value
    db.add(
        TaskLog(
            task_type="analysis",
            project_id=project.id,
            analysis_run_id=run.id,
            level="info",
            message=(
                f"已根据识别版本 v{run.version} 的密集唱歌区"
                f"（{min_sec}–{max_sec}s）自动生成 {created} 个剪辑区间"
            ),
        )
    )
    db.commit()
    return created
