from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import Settings, get_settings
from app.db.models import User
from app.db.session import get_db
from app.schemas import (
    BatchProjectResponse,
    CreateProjectsBatchRequest,
    CreateProjectsFromFolderRequest,
    DashboardSummaryOut,
    ProjectDetailOut,
    ProjectListResponse,
)
from app.services.file_browser import collect_supported_videos_in_folder
from app.services.project_service import (
    delete_project_record,
    ensure_projects_for_paths,
    get_dashboard_summary,
    get_project_detail,
    list_projects,
)
from app.services.settings_service import (
    get_effective_recording_roots,
    get_validated_recording_dir,
)

router = APIRouter(prefix="/api", tags=["projects"])


@router.get("/dashboard/summary", response_model=DashboardSummaryOut)
def dashboard_summary(
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> DashboardSummaryOut:
    return get_dashboard_summary(db, settings=settings)


@router.get("/projects", response_model=ProjectListResponse)
def list_all_projects(
    q: str = Query(default="", max_length=128),
    status_filter: str = Query(default="", alias="status", max_length=32),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ProjectListResponse:
    return list_projects(
        db,
        query_text=q,
        status=status_filter,
        page=page,
        page_size=page_size,
        settings=settings,
    )


@router.post("/projects/batch", response_model=BatchProjectResponse)
def create_projects_batch(
    payload: CreateProjectsBatchRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> BatchProjectResponse:
    rec_dir = get_validated_recording_dir(db, settings)
    return ensure_projects_for_paths(
        db, rec_dir, get_effective_recording_roots(db, settings, rec_dir),
        payload.relative_paths, settings=settings
    )


@router.post("/projects/from-folder", response_model=BatchProjectResponse)
def create_projects_from_folder(
    payload: CreateProjectsFromFolderRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> BatchProjectResponse:
    rec_dir = get_validated_recording_dir(db, settings)
    recording_roots = get_effective_recording_roots(db, settings, rec_dir)
    paths = collect_supported_videos_in_folder(
        rec_dir,
        recording_roots,
        folder_relative_path=payload.folder_path,
        recursive=payload.recursive,
    )
    if not paths:
        return BatchProjectResponse(created_count=0, existing_count=0, projects=[])
    return ensure_projects_for_paths(
        db, rec_dir, recording_roots, paths, settings=settings
    )


@router.get("/projects/{project_id}", response_model=ProjectDetailOut)
def read_project_detail(
    project_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ProjectDetailOut:
    detail = get_project_detail(
        db, project_id, redis_url=settings.effective_redis_url, settings=settings
    )
    if detail is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return detail


@router.delete("/projects/{project_id}")
def delete_project(
    project_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    deleted = delete_project_record(db, project_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    return {"deleted": True, "source_file_preserved": True}
