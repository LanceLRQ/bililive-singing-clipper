from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models import (
    DetectionSegment,
    EditSegment,
    ExportFile,
    Project,
    ProjectStatus,
    TaskLog,
)
from app.schemas import (
    DetectionSegmentOut,
    EditSegmentInput,
    EditSegmentViewOut,
    ProjectSegmentsResponse,
)


def _get_project_or_404(db: Session, project_id: int) -> Project:
    project = db.get(Project, project_id)
    if project is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return project


def get_project_segments(db: Session, project_id: int) -> ProjectSegmentsResponse:
    project = _get_project_or_404(db, project_id)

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

    export_counts: dict[int, int] = {}
    edit_ids = [e.id for e in edits]
    if edit_ids:
        for seg_id, cnt in db.execute(
            select(ExportFile.edit_segment_id, func.count(ExportFile.id))
            .where(
                ExportFile.edit_segment_id.in_(edit_ids),
                ExportFile.status == "completed",
            )
            .group_by(ExportFile.edit_segment_id)
        ):
            if seg_id is not None:
                export_counts[int(seg_id)] = int(cnt)

    return ProjectSegmentsResponse(
        project_id=project.id,
        project_status=project.status,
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
            EditSegmentViewOut(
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
                is_exported=export_counts.get(e.id, 0) > 0,
                export_count=export_counts.get(e.id, 0),
            )
            for e in edits
        ],
    )


def replace_edit_segments(
    db: Session,
    project_id: int,
    segments: list[EditSegmentInput],
    user_id: int,
) -> ProjectSegmentsResponse:
    """Persist Layer B user edits atomically without touching Layer A detections."""
    project = _get_project_or_404(db, project_id)

    for seg in segments:
        if seg.end_ms <= seg.start_ms:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Segment end_ms must be greater than start_ms",
            )

    existing_by_id = {
        e.id: e
        for e in db.scalars(
            select(EditSegment).where(EditSegment.project_id == project.id)
        ).all()
    }
    valid_det_ids = {
        d_id
        for d_id in db.scalars(
            select(DetectionSegment.id).where(DetectionSegment.project_id == project.id)
        ).all()
    }

    sorted_input = sorted(segments, key=lambda s: (s.start_ms, s.end_ms))
    kept_ids: set[int] = set()

    for order_idx, item in enumerate(sorted_input, start=1):
        src_det_id = (
            item.source_detection_id if item.source_detection_id in valid_det_ids else None
        )
        if item.id is not None and item.id in existing_by_id:
            row = existing_by_id[item.id]
            changed_bounds = row.start_ms != item.start_ms or row.end_ms != item.end_ms
            row.source_detection_id = src_det_id
            row.sort_order = order_idx
            row.title = item.title
            row.start_ms = item.start_ms
            row.end_ms = item.end_ms
            row.label = item.label
            row.is_manually_modified = bool(
                item.is_manually_modified or row.is_manually_modified or changed_bounds
            )
            row.is_confirmed = item.is_confirmed
            row.is_false_positive = item.is_false_positive
            row.notes = item.notes
            row.updated_by = user_id
            kept_ids.add(row.id)
        else:
            row = EditSegment(
                project_id=project.id,
                source_detection_id=src_det_id,
                sort_order=order_idx,
                title=item.title or f"片段 {order_idx:02d}",
                start_ms=item.start_ms,
                end_ms=item.end_ms,
                label=item.label,
                is_manually_modified=True if item.id is None else item.is_manually_modified,
                is_confirmed=item.is_confirmed,
                is_false_positive=item.is_false_positive,
                notes=item.notes,
                updated_by=user_id,
            )
            db.add(row)

    for old_id, old_row in existing_by_id.items():
        if old_id not in kept_ids:
            db.delete(old_row)

    if project.status in (
        ProjectStatus.ANALYZED.value,
        ProjectStatus.UNANALYZED.value,
        ProjectStatus.CONFIRMED.value,
    ):
        project.status = ProjectStatus.PENDING_REVIEW.value

    db.commit()
    return get_project_segments(db, project.id)


def merge_edit_segments(
    db: Session,
    project_id: int,
    segment_ids: list[int],
    title: str | None,
    user_id: int,
) -> ProjectSegmentsResponse:
    project = _get_project_or_404(db, project_id)
    targets = list(
        db.scalars(
            select(EditSegment)
            .where(EditSegment.project_id == project.id, EditSegment.id.in_(segment_ids))
            .order_by(EditSegment.start_ms.asc())
        ).all()
    )
    if len(targets) < 2:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least two existing segments are required to merge",
        )

    merged_start = min(t.start_ms for t in targets)
    merged_end = max(t.end_ms for t in targets)
    primary = targets[0]
    primary.start_ms = merged_start
    primary.end_ms = merged_end
    primary.title = title or primary.title
    primary.is_manually_modified = True
    primary.is_false_positive = False
    primary.updated_by = user_id

    for extra in targets[1:]:
        db.delete(extra)

    db.flush()
    _resequence_edit_segments(db, project.id)
    project.status = ProjectStatus.PENDING_REVIEW.value
    db.commit()
    return get_project_segments(db, project.id)


def split_edit_segment(
    db: Session,
    project_id: int,
    segment_id: int,
    split_at_ms: int,
    user_id: int,
) -> ProjectSegmentsResponse:
    project = _get_project_or_404(db, project_id)
    seg = db.get(EditSegment, segment_id)
    if seg is None or seg.project_id != project.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Segment not found")

    if split_at_ms - seg.start_ms < 500 or seg.end_ms - split_at_ms < 500:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Split point must leave at least 500ms on each side",
        )

    original_end = seg.end_ms
    original_title = seg.title
    seg.end_ms = split_at_ms
    seg.title = f"{original_title} (1)" if original_title else "片段 (1)"
    seg.is_manually_modified = True
    seg.is_confirmed = False
    seg.updated_by = user_id

    right = EditSegment(
        project_id=project.id,
        source_detection_id=seg.source_detection_id,
        sort_order=seg.sort_order + 1,
        title=f"{original_title} (2)" if original_title else "片段 (2)",
        start_ms=split_at_ms,
        end_ms=original_end,
        label=seg.label,
        is_manually_modified=True,
        is_confirmed=False,
        is_false_positive=False,
        notes=seg.notes,
        updated_by=user_id,
    )
    db.add(right)
    db.flush()
    _resequence_edit_segments(db, project.id)
    project.status = ProjectStatus.PENDING_REVIEW.value
    db.commit()
    return get_project_segments(db, project.id)


def confirm_project_review(
    db: Session, project_id: int, user_id: int
) -> ProjectSegmentsResponse:
    project = _get_project_or_404(db, project_id)
    active_edits = list(
        db.scalars(
            select(EditSegment).where(
                EditSegment.project_id == project.id,
                EditSegment.is_false_positive.is_(False),
            )
        ).all()
    )
    if not active_edits:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No active clip segments available to confirm",
        )

    # If user confirmed specific segments, keep them; if none marked yet, confirm all active ones.
    if not any(e.is_confirmed for e in active_edits):
        for seg in active_edits:
            seg.is_confirmed = True
            seg.updated_by = user_id

    project.status = ProjectStatus.CONFIRMED.value
    project.confirmed_at = datetime.now(UTC)
    confirmed_cnt = sum(1 for e in active_edits if e.is_confirmed)
    db.add(
        TaskLog(
            task_type="review",
            project_id=project.id,
            level="info",
            message=f"人工复核已确认（有效切片区间 {confirmed_cnt} 个）",
        )
    )
    db.commit()
    return get_project_segments(db, project.id)


def _resequence_edit_segments(db: Session, project_id: int) -> None:
    rows = list(
        db.scalars(
            select(EditSegment)
            .where(EditSegment.project_id == project_id)
            .order_by(EditSegment.start_ms.asc(), EditSegment.end_ms.asc())
        ).all()
    )
    for idx, row in enumerate(rows, start=1):
        row.sort_order = idx
