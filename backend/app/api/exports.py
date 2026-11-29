from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import Settings, get_settings
from app.db.models import User
from app.db.session import get_db
from app.schemas import (
    CreateExportRequest,
    DeleteExportJobResponse,
    ExportJobDetailOut,
    ExportJobListResponse,
    ExportPreviewRequest,
    ExportPreviewResponse,
)
from app.services.export_service import (
    build_export_preview,
    cancel_export_job,
    create_export_job,
    delete_export_job,
    get_export_job_detail,
    list_export_jobs,
    retry_export_job,
)

router = APIRouter(prefix="/api", tags=["exports"])


@router.post(
    "/projects/{project_id}/exports/preview",
    response_model=ExportPreviewResponse,
)
def preview_project_export(
    project_id: int,
    payload: ExportPreviewRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportPreviewResponse:
    return build_export_preview(db, settings, project_id, payload)


@router.post(
    "/projects/{project_id}/exports",
    response_model=ExportJobDetailOut,
)
def start_project_export(
    project_id: int,
    payload: CreateExportRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportJobDetailOut:
    return create_export_job(db, settings, project_id, current_user.id, payload)


@router.get("/exports/jobs", response_model=ExportJobListResponse)
def get_export_jobs(
    project_id: int | None = Query(default=None),
    status_filter: str | None = Query(default=None, alias="status", max_length=24),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=100),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportJobListResponse:
    return list_export_jobs(
        db,
        project_id=project_id,
        status_filter=status_filter,
        page=page,
        page_size=page_size,
        redis_url=settings.effective_redis_url,
    )


@router.get("/exports/jobs/{job_id}", response_model=ExportJobDetailOut)
def read_export_job(
    job_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportJobDetailOut:
    return get_export_job_detail(db, job_id, redis_url=settings.effective_redis_url)


@router.post("/exports/jobs/{job_id}/retry", response_model=ExportJobDetailOut)
def retry_job(
    job_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportJobDetailOut:
    return retry_export_job(db, settings, job_id)


@router.post("/exports/jobs/{job_id}/cancel", response_model=ExportJobDetailOut)
def cancel_job(
    job_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ExportJobDetailOut:
    return cancel_export_job(db, job_id, redis_url=settings.effective_redis_url)


@router.delete("/exports/jobs/{job_id}", response_model=DeleteExportJobResponse)
def remove_export_job(
    job_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> DeleteExportJobResponse:
    return delete_export_job(db, settings, job_id)
