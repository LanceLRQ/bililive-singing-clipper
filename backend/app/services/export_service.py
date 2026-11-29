from datetime import UTC, datetime
from types import EllipsisType

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import (
    EditSegment,
    ExportFile,
    ExportJob,
    Project,
    ProjectStatus,
    SourceFile,
    TaskLog,
)
from app.schemas import (
    CreateExportRequest,
    DeleteExportJobResponse,
    ExportFileOut,
    ExportJobDetailOut,
    ExportJobListResponse,
    ExportPreviewItem,
    ExportPreviewRequest,
    ExportPreviewResponse,
)
from app.security.path_guard import (
    assert_not_overwriting_source,
    normalize_relative_subpath,
    resolve_subpath,
)
from app.services.export_progress import (
    clear_file_progress,
    clear_job_progress,
    get_jobs_progress_batch,
    set_file_progress,
    summarize_files_progress,
)
from app.services.ffmpeg_exporter import (
    ClipCancelledError,
    dedup_output_path,
    execute_ffmpeg_clip,
    sanitize_filename,
)
from app.services.local_runner import get_local_runner, is_shutting_down
from app.services.settings_service import (
    get_app_settings,
    get_effective_export_roots,
    get_effective_recording_roots,
    get_validated_export_dir,
    get_validated_recording_dir,
)


def _select_segments_for_export(
    db: Session, project_id: int, segment_ids: list[int] | None
) -> list[EditSegment]:
    query = (
        select(EditSegment)
        .where(
            EditSegment.project_id == project_id,
            EditSegment.is_false_positive.is_(False),
        )
        .order_by(EditSegment.sort_order.asc(), EditSegment.start_ms.asc())
    )
    if segment_ids:
        query = query.where(EditSegment.id.in_(segment_ids))
        segs = list(db.scalars(query).all())
    else:
        all_active = list(db.scalars(query).all())
        confirmed = [s for s in all_active if s.is_confirmed]
        segs = confirmed if confirmed else all_active

    if not segs:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No valid clip segments selected for export",
        )
    return segs


def _determine_subfolder(
    mode: str, project_title: str, explicit_subfolder: str | None
) -> str:
    if explicit_subfolder and explicit_subfolder.strip():
        normalize_relative_subpath(explicit_subfolder)
        return "/".join(
            sanitize_filename(part, "group")
            for part in explicit_subfolder.strip().replace("\\", "/").split("/")
            if part.strip()
        )

    safe_title = sanitize_filename(project_title, "recording")
    if mode == "flat":
        return ""
    if mode == "source_video":
        return safe_title
    ts = datetime.now(UTC).strftime("%Y%m%d_%H%M%S")
    return f"{ts}_{safe_title}"


def _render_output_filename(
    template: str,
    *,
    index: int,
    segment_title: str,
    project_title: str,
    ext: str,
) -> str:
    safe_seg = sanitize_filename(segment_title, f"clip_{index:02d}")
    safe_proj = sanitize_filename(project_title, "video")
    try:
        rendered = template.format(
            index=index,
            title=safe_seg,
            project=safe_proj,
        )
    except (KeyError, ValueError, IndexError):
        rendered = f"{index:02d}_{safe_seg}"
    base = sanitize_filename(rendered, f"{index:02d}_{safe_seg}")
    return f"{base}{ext}"


def _target_extension(export_mode: str, audio_codec: str) -> str:
    if export_mode == "audio_only":
        if audio_codec == "mp3":
            return ".mp3"
        if audio_codec == "flac":
            return ".flac"
        return ".m4a"
    return ".mp4"


def build_export_preview(
    db: Session,
    settings: Settings,
    project_id: int,
    payload: ExportPreviewRequest,
) -> ExportPreviewResponse:
    project = db.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")

    exp_dir = get_validated_export_dir(db, settings)
    export_roots = get_effective_export_roots(db, settings, exp_dir)
    app_cfg = get_app_settings(db, settings)
    subfolder_mode = str(app_cfg.get("export_subfolder_mode") or "timestamp_group")
    naming_tpl = str(app_cfg.get("export_naming_template") or "{index:02d}_{title}")
    conflict_policy = payload.conflict_policy or str(
        app_cfg.get("export_conflict_policy") or "rename"
    )

    subfolder = _determine_subfolder(subfolder_mode, project.title, payload.output_subfolder)
    segs = _select_segments_for_export(db, project_id, payload.segment_ids)
    ext = _target_extension(payload.export_mode, payload.audio_codec)

    items: list[ExportPreviewItem] = []
    for idx, seg in enumerate(segs, start=1):
        fname = _render_output_filename(
            naming_tpl,
            index=idx,
            segment_title=seg.title or f"片段_{idx:02d}",
            project_title=project.title,
            ext=ext,
        )
        rel_out = f"{subfolder}/{fname}" if subfolder else fname
        target_path, safe_rel = resolve_subpath(
            exp_dir, rel_out, export_roots, must_exist=False
        )
        items.append(
            ExportPreviewItem(
                edit_segment_id=seg.id,
                title=seg.title or f"片段 {idx:02d}",
                start_ms=seg.start_ms,
                end_ms=seg.end_ms,
                duration_ms=seg.end_ms - seg.start_ms,
                relative_output_path=safe_rel,
                conflict_exists=target_path.exists(),
            )
        )

    warning = (
        "快速流复制模式不重新编码，但仅能从输入流最近的关键帧(I帧)起切，"
        "实际起点可能存在 0–3 秒偏差；若追求毫秒级准确切点请选择标准重编码。"
        if payload.export_mode == "copy"
        else None
    )

    return ExportPreviewResponse(
        project_id=project.id,
        output_subfolder=subfolder,
        export_mode=payload.export_mode,
        video_codec="copy" if payload.export_mode == "copy" else payload.video_codec,
        audio_codec=payload.audio_codec,
        conflict_policy=conflict_policy,
        keyframe_warning=warning,
        items=items,
    )


def create_export_job(
    db: Session,
    settings: Settings,
    project_id: int,
    user_id: int,
    payload: CreateExportRequest,
    *,
    run_inline: bool = False,
) -> ExportJobDetailOut:
    """Create a batch export job ONLY after explicit user confirmation."""
    if not payload.confirmed_by_user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="必须由用户主动确认（confirmed_by_user=true）后才能执行视频切片导出",
        )

    preview = build_export_preview(db, settings, project_id, payload)
    project = db.get(Project, project_id)
    assert project is not None
    sf = db.get(SourceFile, project.source_file_id)
    assert sf is not None

    rec_dir = get_validated_recording_dir(db, settings)
    exp_dir = get_validated_export_dir(db, settings)
    export_roots = get_effective_export_roots(db, settings, exp_dir)
    source_path, _ = resolve_subpath(
        rec_dir, sf.relative_path, get_effective_recording_roots(db, settings, rec_dir),
        must_exist=True, require_file=True,
    )

    job = ExportJob(
        project_id=project.id,
        created_by=user_id,
        confirmed_by_user=True,
        output_subfolder=preview.output_subfolder,
        export_mode=preview.export_mode,
        video_codec=preview.video_codec,
        audio_codec=preview.audio_codec,
        crf=payload.crf,
        conflict_policy=preview.conflict_policy,
        status="queued",
        total_items=len(preview.items),
        completed_items=0,
        failed_items=0,
    )
    db.add(job)
    db.flush()

    for item in preview.items:
        target_path, safe_rel = resolve_subpath(
            exp_dir, item.relative_output_path, export_roots, must_exist=False
        )
        assert_not_overwriting_source(target_path, source_path)
        db.add(
            ExportFile(
                export_job_id=job.id,
                edit_segment_id=item.edit_segment_id,
                relative_output_path=safe_rel,
                status="queued",
                verified_ok=False,
            )
        )

    project.status = ProjectStatus.QUEUED_EXPORT.value
    project.confirmed_at = project.confirmed_at or datetime.now(UTC)
    db.add(
        TaskLog(
            task_type="export",
            project_id=project.id,
            export_job_id=job.id,
            level="info",
            message=f"用户已确认创建导出任务 #{job.id}（共 {job.total_items} 个片段）",
        )
    )
    db.commit()
    db.refresh(job)

    if run_inline:
        execute_export_job(db, settings, job.id)
    else:
        _enqueue_export_job(db, settings, job)

    return get_export_job_detail(db, job.id, redis_url=settings.effective_redis_url)


def _enqueue_export_job(db: Session, settings: Settings, job: ExportJob) -> None:
    if settings.task_executor == "local":
        task_id = get_local_runner().submit_export(job.id)
        queue = "本地异步队列"
    else:
        from app.workers.tasks import run_export_job_task

        task_id = run_export_job_task.delay(job.id).id
        queue = "FFmpeg Worker"
    db.add(
        TaskLog(
            task_type="export",
            celery_task_id=task_id,
            project_id=job.project_id,
            export_job_id=job.id,
            level="info",
            message=f"导出任务 #{job.id} 已入队 {queue}",
        )
    )
    db.commit()


def execute_export_job(db: Session, settings: Settings, job_id: int) -> ExportJob:
    job = db.get(ExportJob, job_id)
    if job is None:
        raise ValueError(f"ExportJob {job_id} not found")
    if job.status in ("completed", "cancelled"):
        return job
    if not job.confirmed_by_user:
        raise PermissionError("Refusing to run unconfirmed ExportJob")

    project = db.get(Project, job.project_id)
    assert project is not None
    sf = db.get(SourceFile, project.source_file_id)
    assert sf is not None

    rec_dir = get_validated_recording_dir(db, settings)
    exp_dir = get_validated_export_dir(db, settings)
    export_roots = get_effective_export_roots(db, settings, exp_dir)
    source_path, _ = resolve_subpath(
        rec_dir, sf.relative_path, get_effective_recording_roots(db, settings, rec_dir),
        must_exist=True, require_file=True,
    )

    job.status = "running"
    job.started_at = job.started_at or datetime.now(UTC)
    job.error_message = None
    project.status = ProjectStatus.EXPORTING.value
    db.commit()

    files = list(
        db.scalars(
            select(ExportFile)
            .where(ExportFile.export_job_id == job.id)
            .order_by(ExportFile.id.asc())
        ).all()
    )

    def _is_cancelled() -> bool:
        db.refresh(job)
        return job.status == "cancelled" or is_shutting_down()

    def _sync_job_counters() -> None:
        statuses = list(
            db.scalars(select(ExportFile.status).where(ExportFile.export_job_id == job.id)).all()
        )
        job.completed_items = sum(1 for st in statuses if st in ("completed", "skipped"))
        job.failed_items = sum(1 for st in statuses if st == "failed")

    used_encoders: list[str] = []

    for ef in files:
        if ef.status in ("completed", "skipped"):
            continue
        if _is_cancelled():
            ef.status = "cancelled"
            clear_file_progress(settings.effective_redis_url, job.id, ef.id)
            continue

        seg = db.get(EditSegment, ef.edit_segment_id) if ef.edit_segment_id else None
        if seg is None:
            ef.status = "failed"
            ef.error_message = "关联切片区间已不存在"
            _sync_job_counters()
            db.commit()
            continue

        target_path, safe_rel = resolve_subpath(
            exp_dir, ef.relative_output_path, export_roots, must_exist=False
        )
        assert_not_overwriting_source(target_path, source_path)

        if target_path.exists():
            if job.conflict_policy == "skip":
                ef.status = "skipped"
                ef.error_message = "目标文件已存在（按策略跳过）"
                _sync_job_counters()
                db.commit()
                continue
            if job.conflict_policy == "rename":
                target_path = dedup_output_path(target_path)
                _, safe_rel = resolve_subpath(
                    exp_dir,
                    str(target_path.relative_to(exp_dir.resolve())),
                    export_roots,
                    must_exist=False,
                )
                ef.relative_output_path = safe_rel

        ef.status = "running"
        ef.error_message = None
        db.commit()

        def _on_clip_progress(
            progress: float,
            eta_seconds: int | None,
            speed: float | None,
            processed_ms: int,
            *,
            _job_id: int = job.id,
            _file_id: int = ef.id,
        ) -> None:
            set_file_progress(
                settings.effective_redis_url,
                _job_id,
                _file_id,
                progress=progress,
                eta_seconds=eta_seconds,
                speed=speed,
                processed_ms=processed_ms,
            )

        try:
            res = execute_ffmpeg_clip(
                source_path,
                target_path,
                start_ms=seg.start_ms,
                end_ms=seg.end_ms,
                export_mode=job.export_mode,
                video_codec=job.video_codec,
                audio_codec=job.audio_codec,
                crf=job.crf if job.crf is not None else 23,
                is_cancelled=_is_cancelled,
                on_progress=_on_clip_progress,
            )
            ef.status = "completed"
            ef.file_size = res.file_size
            ef.duration_ms = res.duration_ms
            ef.verified_ok = res.verified_ok
            if res.encoder_used and res.encoder_used not in used_encoders:
                used_encoders.append(res.encoder_used)
        except ClipCancelledError as exc:
            ef.status = "cancelled"
            ef.error_message = str(exc)
        except Exception as exc:
            ef.status = "failed"
            ef.error_message = str(exc)
            db.add(
                TaskLog(
                    task_type="export",
                    project_id=project.id,
                    export_job_id=job.id,
                    level="error",
                    message=f"片段 {ef.relative_output_path} 导出失败：{exc}",
                )
            )
        finally:
            clear_file_progress(settings.effective_redis_url, job.id, ef.id)
        _sync_job_counters()
        db.commit()

    db.refresh(job)
    all_files = list(
        db.scalars(select(ExportFile).where(ExportFile.export_job_id == job.id)).all()
    )
    completed_cnt = sum(1 for f in all_files if f.status in ("completed", "skipped"))
    failed_cnt = sum(1 for f in all_files if f.status == "failed")
    cancelled_cnt = sum(1 for f in all_files if f.status == "cancelled")

    job.completed_items = completed_cnt
    job.failed_items = failed_cnt
    job.finished_at = datetime.now(UTC)

    if job.status == "cancelled" or (cancelled_cnt > 0 and failed_cnt == 0):
        job.status = "cancelled"
        project.status = ProjectStatus.CONFIRMED.value
    elif failed_cnt > 0:
        job.status = "failed"
        job.error_message = f"{failed_cnt} 个片段导出失败"
        project.status = ProjectStatus.EXPORT_FAILED.value
    else:
        job.status = "completed"
        project.status = ProjectStatus.EXPORTED.value
        project.last_exported_at = job.finished_at

    encoder_note = f"，编码器：{', '.join(used_encoders)}" if used_encoders else ""
    db.add(
        TaskLog(
            task_type="export",
            project_id=project.id,
            export_job_id=job.id,
            level="info" if job.status == "completed" else "warning",
            message=(
                f"导出任务 #{job.id} 结束（状态：{job.status}，"
                f"完成 {completed_cnt}/{job.total_items}，失败 {failed_cnt}{encoder_note}）"
            ),
        )
    )
    db.commit()
    clear_job_progress(settings.effective_redis_url, job.id)
    db.refresh(job)
    return job


def retry_export_job(
    db: Session, settings: Settings, job_id: int, *, run_inline: bool = False
) -> ExportJobDetailOut:
    job = db.get(ExportJob, job_id)
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Export job not found")
    if not job.confirmed_by_user:
        raise HTTPException(status_code=400, detail="必须由用户主动确认后才能执行视频切片导出")
    if settings.task_executor == "local" and get_local_runner().is_active("export", job_id):
        return get_export_job_detail(db, job_id, redis_url=settings.effective_redis_url)
    files = list(
        db.scalars(select(ExportFile).where(ExportFile.export_job_id == job.id)).all()
    )
    for ef in files:
        if ef.status in ("failed", "cancelled"):
            ef.status = "queued"
            ef.error_message = None
    job.status = "queued"
    job.failed_items = 0
    job.error_message = None
    project = db.get(Project, job.project_id)
    if project is not None:
        project.status = ProjectStatus.QUEUED_EXPORT.value
    db.commit()
    clear_job_progress(settings.effective_redis_url, job.id)

    if run_inline:
        execute_export_job(db, settings, job.id)
    else:
        _enqueue_export_job(db, settings, job)
    return get_export_job_detail(db, job.id, redis_url=settings.effective_redis_url)


def cancel_export_job(
    db: Session, job_id: int, *, redis_url: str | None | EllipsisType = ...
) -> ExportJobDetailOut:
    job = db.get(ExportJob, job_id)
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Export job not found")
    effective_redis_url = get_settings().effective_redis_url if redis_url is ... else redis_url
    if job.status in ("queued", "running"):
        job.status = "cancelled"
        for ef in db.scalars(
            select(ExportFile).where(
                ExportFile.export_job_id == job.id, ExportFile.status == "queued"
            )
        ):
            ef.status = "cancelled"
        project = db.get(Project, job.project_id)
        if project is not None:
            project.status = ProjectStatus.CONFIRMED.value
        db.commit()
        clear_job_progress(effective_redis_url, job.id)
    return get_export_job_detail(db, job.id, redis_url=effective_redis_url)


def list_export_jobs(
    db: Session,
    project_id: int | None = None,
    *,
    status_filter: str | None = None,
    page: int = 1,
    page_size: int = 10,
    redis_url: str | None | EllipsisType = ...,
) -> ExportJobListResponse:
    stmt = select(ExportJob, Project.title).join(Project, ExportJob.project_id == Project.id)
    if project_id is not None:
        stmt = stmt.where(ExportJob.project_id == project_id)
    if status_filter and status_filter.strip():
        stmt = stmt.where(ExportJob.status == status_filter.strip())

    total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = list(
        db.execute(
            stmt.order_by(ExportJob.created_at.desc(), ExportJob.id.desc())
            .offset(max(0, (page - 1) * page_size))
            .limit(page_size)
        ).all()
    )
    return ExportJobListResponse(
        total=total,
        page=page,
        page_size=page_size,
        items=_build_job_details(db, rows, redis_url=redis_url),
    )


def delete_export_job(
    db: Session, settings: Settings, job_id: int
) -> DeleteExportJobResponse:
    """Delete a cancelled export job record without modifying any files on disk."""
    job = db.get(ExportJob, job_id)
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Export job not found")
    if job.status != "cancelled":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="仅支持删除已取消的导出任务"
        )
    if settings.task_executor == "local" and get_local_runner().is_active("export", job_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail="该导出任务仍在停止中，请稍后再试"
        )

    db.query(TaskLog).filter(TaskLog.export_job_id == job.id).delete(synchronize_session=False)
    db.delete(job)
    db.commit()
    clear_job_progress(settings.effective_redis_url, job_id)
    return DeleteExportJobResponse(deleted=True, files_preserved=True)


def get_export_job_detail(
    db: Session, job_id: int, *, redis_url: str | None | EllipsisType = ...
) -> ExportJobDetailOut:
    row = db.execute(
        select(ExportJob, Project.title)
        .join(Project, ExportJob.project_id == Project.id)
        .where(ExportJob.id == job_id)
    ).first()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Export job not found")
    return _build_job_details(db, [row], redis_url=redis_url)[0]


def _build_job_details(
    db: Session,
    rows: list[tuple[ExportJob, str]],
    *,
    redis_url: str | None | EllipsisType = ...,
) -> list[ExportJobDetailOut]:
    if not rows:
        return []

    job_ids = [job.id for job, _ in rows]
    all_files = list(
        db.scalars(
            select(ExportFile)
            .where(ExportFile.export_job_id.in_(job_ids))
            .order_by(ExportFile.id.asc())
        ).all()
    )
    files_by_job: dict[int, list[ExportFile]] = {}
    seg_ids: list[int] = []
    for ef in all_files:
        files_by_job.setdefault(ef.export_job_id, []).append(ef)
        if ef.edit_segment_id is not None:
            seg_ids.append(ef.edit_segment_id)

    seg_durations: dict[int, int] = {}
    if seg_ids:
        for seg_id, start_ms, end_ms in db.execute(
            select(EditSegment.id, EditSegment.start_ms, EditSegment.end_ms).where(
                EditSegment.id.in_(list(dict.fromkeys(seg_ids)))
            )
        ).all():
            seg_durations[seg_id] = max(0, end_ms - start_ms)

    effective_redis_url = get_settings().effective_redis_url if redis_url is ... else redis_url
    live_batch = get_jobs_progress_batch(effective_redis_url, job_ids)

    details: list[ExportJobDetailOut] = []
    for job, project_title in rows:
        files = files_by_job.get(job.id, [])
        per_file, job_progress, job_eta = summarize_files_progress(
            job_status=job.status,
            files=files,
            live_map=live_batch.get(job.id, {}),
            seg_durations=seg_durations,
            total_items=job.total_items,
            completed_items=job.completed_items,
            failed_items=job.failed_items,
        )
        details.append(
            ExportJobDetailOut(
                id=job.id,
                project_id=job.project_id,
                project_title=project_title,
                confirmed_by_user=job.confirmed_by_user,
                output_subfolder=job.output_subfolder,
                export_mode=job.export_mode,
                video_codec=job.video_codec,
                audio_codec=job.audio_codec,
                crf=job.crf,
                conflict_policy=job.conflict_policy,
                status=job.status,
                total_items=job.total_items,
                completed_items=job.completed_items,
                failed_items=job.failed_items,
                progress=job_progress,
                eta_seconds=job_eta,
                error_message=job.error_message,
                started_at=job.started_at,
                created_at=job.created_at,
                finished_at=job.finished_at,
                files=[
                    ExportFileOut(
                        id=f.id,
                        edit_segment_id=f.edit_segment_id,
                        relative_output_path=f.relative_output_path,
                        file_size=f.file_size,
                        duration_ms=f.duration_ms,
                        status=f.status,
                        verified_ok=f.verified_ok,
                        error_message=f.error_message,
                        progress=per_file.get(f.id, (0.0, None, None))[0],
                        eta_seconds=per_file.get(f.id, (0.0, None, None))[1],
                        target_duration_ms=per_file.get(f.id, (0.0, None, None))[2],
                    )
                    for f in files
                ],
            )
        )
    return details


def _to_job_detail(db: Session, job: ExportJob, project_title: str) -> ExportJobDetailOut:
    return _build_job_details(db, [(job, project_title)])[0]
