from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import Settings, get_settings
from app.db.models import User
from app.db.session import get_db
from app.schemas import FileBrowserResponse, ProbeFileRequest, SourceFileOut
from app.services.file_browser import list_directory_entries
from app.services.project_service import probe_source_file
from app.services.recording_parser import CompiledRecordingRules
from app.services.settings_service import (
    get_app_settings,
    get_effective_export_roots,
    get_effective_recording_roots,
    get_validated_export_dir,
    get_validated_recording_dir,
)

router = APIRouter(prefix="/api/files", tags=["files"])


@router.get("/recordings", response_model=FileBrowserResponse)
def browse_recordings(
    path: str = Query(default="", max_length=1024),
    only_supported: bool = Query(default=True),
    search: str = Query(default="", max_length=128),
    sort_by: Literal["recorded_at", "name", "size", "mtime"] = Query(default="name"),
    sort_order: Literal["asc", "desc"] = Query(default="asc"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FileBrowserResponse:
    rec_dir = get_validated_recording_dir(db, settings)
    recording_rules = CompiledRecordingRules.from_app_settings(get_app_settings(db, settings))
    return list_directory_entries(
        db=db,
        base_dir=rec_dir,
        allowed_roots=get_effective_recording_roots(db, settings, rec_dir),
        kind="recordings",
        relative_dir=path,
        only_supported=only_supported,
        search=search,
        sort_by=sort_by,
        sort_order=sort_order,
        page=page,
        page_size=page_size,
        recording_rules=recording_rules,
    )


@router.get("/exports", response_model=FileBrowserResponse)
def browse_exports(
    path: str = Query(default="", max_length=1024),
    only_supported: bool = Query(default=False),
    search: str = Query(default="", max_length=128),
    sort_by: Literal["name", "size", "mtime"] = Query(default="mtime"),
    sort_order: Literal["asc", "desc"] = Query(default="desc"),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FileBrowserResponse:
    exp_dir = get_validated_export_dir(db, settings)
    return list_directory_entries(
        db=db,
        base_dir=exp_dir,
        allowed_roots=get_effective_export_roots(db, settings, exp_dir),
        kind="exports",
        relative_dir=path,
        only_supported=only_supported,
        search=search,
        sort_by=sort_by,
        sort_order=sort_order,
        page=page,
        page_size=page_size,
    )


@router.post("/probe", response_model=SourceFileOut)
def probe_recording_file(
    payload: ProbeFileRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SourceFileOut:
    rec_dir = get_validated_recording_dir(db, settings)
    try:
        sf = probe_source_file(
            db,
            rec_dir,
            get_effective_recording_roots(db, settings, rec_dir),
            payload.relative_path,
            compute_hash=payload.compute_hash,
        )
    except RuntimeError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    return SourceFileOut(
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
    )
