from datetime import UTC, datetime
from pathlib import Path

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import (
    AnalysisRun,
    DetectionSegment,
    EditSegment,
    ExportFile,
    ExportJob,
    Project,
    ProjectStatus,
    SourceFile,
    TaskLog,
)
from app.schemas import (
    AnalysisRunOut,
    BatchProjectResponse,
    DashboardSummaryOut,
    DetectionSegmentOut,
    EditSegmentOut,
    ExportJobOut,
    FilePreviewOut,
    ProjectDetailOut,
    ProjectListResponse,
    ProjectSummaryOut,
    SourceFileOut,
)
from app.security.path_guard import (
    SUPPORTED_VIDEO_EXTENSIONS,
    PathSecurityError,
    resolve_subpath,
)
from app.services.export_progress import get_jobs_progress_batch, summarize_files_progress
from app.services.media_probe import compute_sampled_hash, probe_video_metadata
from app.services.recording_parser import CompiledRecordingRules
from app.services.settings_service import (
    get_app_settings,
    get_effective_recording_roots,
    get_validated_recording_dir,
)
from app.services.waveform import extract_waveform_envelope, get_waveform_cache_path


def _resolve_recording_rules(
    db: Session,
    settings: Settings | None = None,
    recording_rules: CompiledRecordingRules | None = None,
) -> CompiledRecordingRules:
    if recording_rules is not None:
        return recording_rules
    effective_settings = settings or get_settings()
    app_cfg = get_app_settings(db, effective_settings)
    return CompiledRecordingRules.from_app_settings(app_cfg)


def _build_project_summary(
    db: Session,
    project: Project,
    source_file: SourceFile,
    *,
    recording_rules: CompiledRecordingRules | None = None,
) -> ProjectSummaryOut:
    det_count = (
        db.scalar(
            select(func.count(DetectionSegment.id)).where(
                DetectionSegment.analysis_run_id == project.active_analysis_run_id
            )
        )
        if project.active_analysis_run_id is not None
        else 0
    )
    edit_count = db.scalar(
        select(func.count(EditSegment.id)).where(
            EditSegment.project_id == project.id, EditSegment.is_false_positive.is_(False)
        )
    )
    confirmed_count = db.scalar(
        select(func.count(EditSegment.id)).where(
            EditSegment.project_id == project.id,
            EditSegment.is_confirmed.is_(True),
            EditSegment.is_false_positive.is_(False),
        )
    )
    export_count = db.scalar(
        select(func.count(ExportJob.id)).where(ExportJob.project_id == project.id)
    )

    parsed = (
        recording_rules.parse_file(source_file.relative_path, source_file.file_name)
        if recording_rules is not None
        else None
    )

    return ProjectSummaryOut(
        id=project.id,
        title=project.title,
        status=project.status,
        relative_path=source_file.relative_path,
        file_name=source_file.file_name,
        extension=source_file.extension,
        file_size=source_file.file_size,
        duration_ms=source_file.duration_ms,
        width=source_file.width,
        height=source_file.height,
        video_codec=source_file.video_codec,
        audio_codec=source_file.audio_codec,
        last_analyzed_at=project.last_analyzed_at,
        last_exported_at=project.last_exported_at,
        confirmed_at=project.confirmed_at,
        cache_stale_reason=project.cache_stale_reason,
        detection_count=int(det_count or 0),
        edit_segment_count=int(edit_count or 0),
        confirmed_segment_count=int(confirmed_count or 0),
        export_job_count=int(export_count or 0),
        parsed=parsed,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


def get_recording_preview(
    db: Session,
    recording_dir: Path,
    allowed_roots: list[Path],
    relative_path: str,
    *,
    settings: Settings | None = None,
    recording_rules: CompiledRecordingRules | None = None,
) -> FilePreviewOut:
    """Return read-only preview metadata for a recording file without creating a Project."""
    resolved, safe_rel = resolve_subpath(
        recording_dir, relative_path, allowed_roots, must_exist=True, require_file=True
    )
    ext = resolved.suffix.lower()
    if ext not in SUPPORTED_VIDEO_EXTENSIONS:
        raise PathSecurityError(f"Unsupported media format: {ext}", status_code=400)

    stat = resolved.stat()
    sf = db.scalar(select(SourceFile).where(SourceFile.relative_path == safe_rel))
    project = (
        db.scalar(select(Project).where(Project.source_file_id == sf.id))
        if sf is not None
        else None
    )
    rules = _resolve_recording_rules(db, settings, recording_rules)
    parsed = rules.parse_file(safe_rel, resolved.name)

    return FilePreviewOut(
        relative_path=safe_rel,
        file_name=resolved.name,
        title=project.title if project is not None else resolved.stem,
        extension=ext.lstrip("."),
        file_size=int(stat.st_size),
        duration_ms=sf.duration_ms if sf is not None else None,
        width=sf.width if sf is not None else None,
        height=sf.height if sf is not None else None,
        video_codec=sf.video_codec if sf is not None else None,
        audio_codec=sf.audio_codec if sf is not None else None,
        format_name=sf.format_name if sf is not None else None,
        last_probed_at=sf.last_probed_at if sf is not None else None,
        project_id=project.id if project is not None else None,
        project_status=project.status if project is not None else None,
        parsed=parsed,
    )


def ensure_projects_for_paths(
    db: Session,
    recording_dir: Path,
    allowed_roots: list[Path],
    relative_paths: list[str],
    *,
    settings: Settings | None = None,
    recording_rules: CompiledRecordingRules | None = None,
) -> BatchProjectResponse:
    """Idempotently create or reopen projects for recording files.

    Re-selecting the same video never creates duplicate projects or triggers auto-export.
    """
    rules = _resolve_recording_rules(db, settings, recording_rules)
    created_count = 0
    existing_count = 0
    result_projects: list[ProjectSummaryOut] = []

    seen: set[str] = set()
    for rel in relative_paths:
        resolved, safe_rel = resolve_subpath(
            recording_dir, rel, allowed_roots, must_exist=True, require_file=True
        )
        if safe_rel in seen:
            continue
        seen.add(safe_rel)

        ext = resolved.suffix.lower()
        if ext not in SUPPORTED_VIDEO_EXTENSIONS:
            raise PathSecurityError(f"Unsupported media format: {ext}", status_code=400)

        stat = resolved.stat()
        sf = db.scalar(select(SourceFile).where(SourceFile.relative_path == safe_rel))
        if sf is None:
            sf = SourceFile(
                relative_path=safe_rel,
                file_name=resolved.name,
                extension=ext.lstrip("."),
                file_size=int(stat.st_size),
                mtime_ns=int(stat.st_mtime_ns),
                file_missing=False,
            )
            db.add(sf)
            db.flush()
        else:
            sf.file_missing = False
            size_changed = sf.file_size != int(stat.st_size)
            mtime_changed = sf.mtime_ns != int(stat.st_mtime_ns)
            if size_changed or mtime_changed:
                sf.file_size = int(stat.st_size)
                sf.mtime_ns = int(stat.st_mtime_ns)
                if sf.project is not None and sf.project.active_analysis_run_id is not None:
                    sf.project.cache_stale_reason = (
                        "检测到源文件大小或修改时间已变更，旧识别结果可能已失效，可按需重新识别。"
                    )

        project = db.scalar(select(Project).where(Project.source_file_id == sf.id))
        if project is None:
            project = Project(
                source_file_id=sf.id,
                title=resolved.stem,
                status=ProjectStatus.UNANALYZED.value,
            )
            db.add(project)
            db.flush()
            created_count += 1
        else:
            existing_count += 1

        result_projects.append(_build_project_summary(db, project, sf, recording_rules=rules))

    db.commit()
    return BatchProjectResponse(
        created_count=created_count,
        existing_count=existing_count,
        projects=result_projects,
    )


def probe_source_file(
    db: Session,
    recording_dir: Path,
    allowed_roots: list[Path],
    relative_path: str,
    *,
    compute_hash: bool = True,
) -> SourceFile:
    """Probe media metadata (ffprobe) and compute sampled hash for a recording."""
    resolved, safe_rel = resolve_subpath(
        recording_dir, relative_path, allowed_roots, must_exist=True, require_file=True
    )
    if resolved.suffix.lower() not in SUPPORTED_VIDEO_EXTENSIONS:
        raise PathSecurityError("Unsupported media file extension", status_code=400)

    stat = resolved.stat()
    sf = db.scalar(select(SourceFile).where(SourceFile.relative_path == safe_rel))
    if sf is None:
        sf = SourceFile(
            relative_path=safe_rel,
            file_name=resolved.name,
            extension=resolved.suffix.lower().lstrip("."),
            file_size=int(stat.st_size),
            mtime_ns=int(stat.st_mtime_ns),
        )
        db.add(sf)
        db.flush()

    previous_hash = sf.sampled_hash
    if compute_hash:
        digest, algo = compute_sampled_hash(resolved)
        sf.sampled_hash = digest
        sf.hash_algorithm = algo
        if previous_hash and previous_hash != digest and sf.project is not None:
            if sf.project.active_analysis_run_id is not None:
                sf.project.cache_stale_reason = (
                    "检测到文件内容指纹变化，历史识别缓存已标记为可能过期。"
                )

    probe = probe_video_metadata(resolved)
    sf.file_size = int(stat.st_size)
    sf.mtime_ns = int(stat.st_mtime_ns)
    sf.duration_ms = probe.duration_ms
    sf.width = probe.width
    sf.height = probe.height
    sf.video_codec = probe.video_codec
    sf.audio_codec = probe.audio_codec
    sf.format_name = probe.format_name
    sf.metadata_json = probe.raw_metadata
    sf.last_probed_at = datetime.now(UTC)
    sf.file_missing = False

    db.commit()
    db.refresh(sf)
    return sf


def generate_project_waveform(
    db: Session, settings: Settings, project_id: int, task_id: str
) -> dict:
    """Generate and persist a waveform with the same semantics in both executors."""
    project = db.get(Project, project_id)
    if project is None:
        return {"status": "not_found"}
    try:
        sf = project.source_file
        rec_dir = get_validated_recording_dir(db, settings)
        resolved, _ = resolve_subpath(
            rec_dir,
            sf.relative_path,
            get_effective_recording_roots(db, settings, rec_dir),
            must_exist=True,
            require_file=True,
        )
        stat = resolved.stat()
        cache_path = get_waveform_cache_path(settings.app_cache_dir, sf.id)
        data = extract_waveform_envelope(
            resolved,
            cache_path,
            source_size=stat.st_size,
            source_mtime_ns=stat.st_mtime_ns,
        )
        sf.waveform_path = str(cache_path)
        db.add(
            TaskLog(
                task_type="waveform",
                celery_task_id=task_id,
                project_id=project_id,
                level="info",
                message=f"后台生成波形完成（{data['sample_count']} 个采样点）",
            )
        )
        db.commit()
        return {"status": "ready", **data}
    except Exception as exc:
        db.rollback()
        db.add(
            TaskLog(
                task_type="waveform",
                celery_task_id=task_id,
                project_id=project_id,
                level="error",
                message=str(exc),
            )
        )
        db.commit()
        raise


def list_projects(
    db: Session,
    *,
    query_text: str = "",
    status: str = "",
    page: int = 1,
    page_size: int = 20,
    settings: Settings | None = None,
    recording_rules: CompiledRecordingRules | None = None,
) -> ProjectListResponse:
    rules = _resolve_recording_rules(db, settings, recording_rules)
    stmt = select(Project, SourceFile).join(SourceFile, Project.source_file_id == SourceFile.id)
    if query_text.strip():
        pattern = f"%{query_text.strip()}%"
        stmt = stmt.where(
            or_(Project.title.ilike(pattern), SourceFile.relative_path.ilike(pattern))
        )
    if status.strip():
        stmt = stmt.where(Project.status == status.strip())

    count_stmt = select(func.count()).select_from(stmt.subquery())
    total = int(db.scalar(count_stmt) or 0)

    rows = db.execute(
        stmt.order_by(Project.updated_at.desc())
        .offset(max(0, (page - 1) * page_size))
        .limit(page_size)
    ).all()

    items = [_build_project_summary(db, proj, sf, recording_rules=rules) for proj, sf in rows]
    return ProjectListResponse(total=total, page=page, page_size=page_size, items=items)


def get_project_detail(
    db: Session,
    project_id: int,
    *,
    redis_url: str | None = None,
    settings: Settings | None = None,
    recording_rules: CompiledRecordingRules | None = None,
) -> ProjectDetailOut | None:
    row = db.execute(
        select(Project, SourceFile)
        .join(SourceFile, Project.source_file_id == SourceFile.id)
        .where(Project.id == project_id)
    ).first()
    if row is None:
        return None
    project, sf = row
    rules = _resolve_recording_rules(db, settings, recording_rules)

    runs = db.scalars(
        select(AnalysisRun)
        .where(AnalysisRun.project_id == project.id)
        .order_by(AnalysisRun.version.desc())
    ).all()

    detections: list[DetectionSegment] = []
    if project.active_analysis_run_id is not None:
        detections = list(
            db.scalars(
                select(DetectionSegment)
                .where(DetectionSegment.analysis_run_id == project.active_analysis_run_id)
                .order_by(DetectionSegment.segment_index.asc())
            ).all()
        )

    edits = list(
        db.scalars(
            select(EditSegment)
            .where(EditSegment.project_id == project.id)
            .order_by(EditSegment.sort_order.asc(), EditSegment.start_ms.asc())
        ).all()
    )
    exports = list(
        db.scalars(
            select(ExportJob)
            .where(ExportJob.project_id == project.id)
            .order_by(ExportJob.created_at.desc())
        ).all()
    )
    export_files_by_job: dict[int, list[ExportFile]] = {}
    live_batch: dict[int, dict[int, dict]] = {}
    seg_durations = {e.id: max(0, e.end_ms - e.start_ms) for e in edits}
    if exports:
        job_ids = [j.id for j in exports]
        all_files = list(
            db.scalars(
                select(ExportFile)
                .where(ExportFile.export_job_id.in_(job_ids))
                .order_by(ExportFile.id.asc())
            ).all()
        )
        for ef in all_files:
            export_files_by_job.setdefault(ef.export_job_id, []).append(ef)
        effective_redis_url = (
            redis_url if redis_url is not None else (settings or get_settings()).effective_redis_url
        )
        live_batch = get_jobs_progress_batch(effective_redis_url, job_ids)

    export_job_outs: list[ExportJobOut] = []
    for j in exports:
        _, job_progress, job_eta = summarize_files_progress(
            job_status=j.status,
            files=export_files_by_job.get(j.id, []),
            live_map=live_batch.get(j.id, {}),
            seg_durations=seg_durations,
            total_items=j.total_items,
            completed_items=j.completed_items,
            failed_items=j.failed_items,
        )
        export_job_outs.append(
            ExportJobOut(
                id=j.id,
                project_id=j.project_id,
                confirmed_by_user=j.confirmed_by_user,
                output_subfolder=j.output_subfolder,
                export_mode=j.export_mode,
                video_codec=j.video_codec,
                audio_codec=j.audio_codec,
                status=j.status,
                total_items=j.total_items,
                completed_items=j.completed_items,
                failed_items=j.failed_items,
                progress=job_progress,
                eta_seconds=job_eta,
                created_at=j.created_at,
                finished_at=j.finished_at,
            )
        )

    return ProjectDetailOut(
        project=_build_project_summary(db, project, sf, recording_rules=rules),
        source_file=SourceFileOut(
            id=sf.id,
            relative_path=sf.relative_path,
            file_name=sf.file_name,
            extension=sf.extension,
            file_size=sf.file_size,
            sampled_hash=sf.sampled_hash,
            hash_algorithm=sf.hash_algorithm,
            duration_ms=sf.duration_ms,
            width=sf.width,
            height=sf.height,
            video_codec=sf.video_codec,
            audio_codec=sf.audio_codec,
            format_name=sf.format_name,
            last_probed_at=sf.last_probed_at,
            file_missing=sf.file_missing,
        ),
        analysis_runs=[
            AnalysisRunOut(
                id=r.id,
                version=r.version,
                model_profile=r.model_profile,
                model_names=list(r.model_names or []),
                device_used=r.device_used,
                status=r.status,
                progress=r.progress,
                current_chunk=r.current_chunk,
                total_chunks=r.total_chunks,
                summary_json=r.summary_json,
                error_message=r.error_message,
                started_at=r.started_at,
                finished_at=r.finished_at,
                created_at=r.created_at,
            )
            for r in runs
        ],
        detection_segments=[
            DetectionSegmentOut(
                id=d.id,
                segment_index=d.segment_index,
                start_ms=d.start_ms,
                end_ms=d.end_ms,
                label=d.label,
                confidence=d.confidence,
                model_name=d.model_name,
                needs_review=d.needs_review,
            )
            for d in detections
        ],
        edit_segments=[
            EditSegmentOut(
                id=e.id,
                source_detection_id=e.source_detection_id,
                sort_order=e.sort_order,
                title=e.title,
                start_ms=e.start_ms,
                end_ms=e.end_ms,
                label=e.label,
                is_manually_modified=e.is_manually_modified,
                is_confirmed=e.is_confirmed,
                is_false_positive=e.is_false_positive,
                notes=e.notes,
            )
            for e in edits
        ],
        export_jobs=export_job_outs,
    )


def delete_project_record(db: Session, project_id: int) -> bool:
    """Delete database records for a project without deleting the original video file."""
    project = db.get(Project, project_id)
    if project is None:
        return False
    source_file = db.get(SourceFile, project.source_file_id)
    db.delete(project)
    if source_file is not None:
        db.delete(source_file)
    db.commit()
    return True


def get_dashboard_summary(
    db: Session,
    *,
    settings: Settings | None = None,
    recording_rules: CompiledRecordingRules | None = None,
) -> DashboardSummaryOut:
    rules = _resolve_recording_rules(db, settings, recording_rules)
    status_counts = {s.value: 0 for s in ProjectStatus}
    rows = db.execute(
        select(Project.status, func.count(Project.id)).group_by(Project.status)
    ).all()
    total = 0
    for st, cnt in rows:
        status_counts[st] = int(cnt)
        total += int(cnt)

    recent_rows = db.execute(
        select(Project, SourceFile)
        .join(SourceFile, Project.source_file_id == SourceFile.id)
        .order_by(Project.updated_at.desc())
        .limit(8)
    ).all()
    recent = [
        _build_project_summary(db, proj, sf, recording_rules=rules) for proj, sf in recent_rows
    ]

    return DashboardSummaryOut(
        total_projects=total,
        status_counts=status_counts,
        recent_projects=recent,
    )
