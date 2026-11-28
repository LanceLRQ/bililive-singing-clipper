from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.db.models import User
from app.db.session import get_db
from app.schemas import (
    MergeSegmentsRequest,
    ProjectSegmentsResponse,
    ReplaceEditSegmentsRequest,
    SplitSegmentRequest,
)
from app.services.segment_service import (
    confirm_project_review,
    get_project_segments,
    merge_edit_segments,
    replace_edit_segments,
    split_edit_segment,
)

router = APIRouter(prefix="/api/projects", tags=["segments"])


@router.get("/{project_id}/segments", response_model=ProjectSegmentsResponse)
def list_project_segments(
    project_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ProjectSegmentsResponse:
    return get_project_segments(db, project_id)


@router.put("/{project_id}/segments", response_model=ProjectSegmentsResponse)
def save_project_segments(
    project_id: int,
    payload: ReplaceEditSegmentsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ProjectSegmentsResponse:
    return replace_edit_segments(db, project_id, payload.segments, current_user.id)


@router.post("/{project_id}/segments/merge", response_model=ProjectSegmentsResponse)
def merge_project_segments(
    project_id: int,
    payload: MergeSegmentsRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ProjectSegmentsResponse:
    return merge_edit_segments(
        db, project_id, payload.segment_ids, payload.title, current_user.id
    )


@router.post(
    "/{project_id}/segments/{segment_id}/split",
    response_model=ProjectSegmentsResponse,
)
def split_project_segment(
    project_id: int,
    segment_id: int,
    payload: SplitSegmentRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ProjectSegmentsResponse:
    return split_edit_segment(
        db, project_id, segment_id, payload.split_at_ms, current_user.id
    )


@router.post("/{project_id}/confirm-review", response_model=ProjectSegmentsResponse)
def confirm_review(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ProjectSegmentsResponse:
    return confirm_project_review(db, project_id, current_user.id)
