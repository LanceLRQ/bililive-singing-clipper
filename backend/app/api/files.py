from pathlib import PurePosixPath
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, get_media_user
from app.config import Settings, get_settings
from app.db.models import User
from app.db.session import get_db
from app.schemas import (
    AnalyzeFileRequest,
    AnalyzeFilesBatchRequest,
    DesktopResolvePathResponse,
    FileBrowserResponse,
    FilePreviewOut,
    ProbeFileRequest,
    SourceFileOut,
    StartAnalysisResponse,
)
from app.security.path_guard import (
    SUPPORTED_VIDEO_EXTENSIONS,
    PathSecurityError,
    normalize_relative_subpath,
    resolve_subpath,
)
from app.services.analysis_service import start_project_analysis, to_analysis_run_out
from app.services.file_browser import list_directory_entries
from app.services.media_stream import stream_video_response
from app.services.project_service import (
    delete_project_record,
    ensure_projects_for_paths,
    get_recording_preview,
    probe_source_file,
)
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


@router.get("/preview", response_model=FilePreviewOut)
def preview_recording_file(
    path: str = Query(..., min_length=1, max_length=1024),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FilePreviewOut:
    rec_dir = get_validated_recording_dir(db, settings)
    return get_recording_preview(
        db,
        rec_dir,
        get_effective_recording_roots(db, settings, rec_dir),
        path,
        settings=settings,
    )


@router.api_route("/stream", methods=["GET", "HEAD"])
def stream_recording_file(
    request: Request,
    path: str = Query(..., min_length=1, max_length=1024),
    _user: User = Depends(get_media_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    rec_dir = get_validated_recording_dir(db, settings)
    resolved_path, _ = resolve_subpath(
        rec_dir,
        path,
        get_effective_recording_roots(db, settings, rec_dir),
        must_exist=True,
        require_file=True,
    )
    ext = resolved_path.suffix.lower()
    if ext not in SUPPORTED_VIDEO_EXTENSIONS:
        raise PathSecurityError(f"Unsupported media format: {ext}", status_code=400)
    return stream_video_response(
        resolved_path,
        request.headers.get("range"),
        head_only=request.method == "HEAD",
    )


@router.get("/desktop-resolve", response_model=DesktopResolvePathResponse)
def resolve_desktop_path(
    kind: Literal["recordings", "exports"] = Query(...),
    path: str = Query(default="", max_length=1024),
    fallback_parent: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> DesktopResolvePathResponse:
    if not settings.desktop_mode:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="仅桌面模式支持打开本地文件或文件夹",
        )
    if kind == "recordings":
        base_dir = get_validated_recording_dir(db, settings)
        allowed_roots = get_effective_recording_roots(db, settings, base_dir)
    else:
        base_dir = get_validated_export_dir(db, settings)
        allowed_roots = get_effective_export_roots(db, settings, base_dir)

    try:
        resolved_path, _ = resolve_subpath(
            base_dir, path, allowed_roots, must_exist=True
        )
        return DesktopResolvePathResponse(
            absolute_path=str(resolved_path),
            is_dir=resolved_path.is_dir(),
        )
    except PathSecurityError as exc:
        if not fallback_parent or exc.status_code != 404:
            raise
        posix_rel = normalize_relative_subpath(path)
        candidate: PurePosixPath = posix_rel.parent
        while True:
            rel_str = "" if str(candidate) == "." else candidate.as_posix()
            try:
                fallback_dir, _ = resolve_subpath(
                    base_dir,
                    rel_str,
                    allowed_roots,
                    must_exist=True,
                    require_dir=True,
                )
                return DesktopResolvePathResponse(
                    absolute_path=str(fallback_dir),
                    is_dir=fallback_dir.is_dir(),
                )
            except PathSecurityError as inner_exc:
                if inner_exc.status_code != 404 or str(candidate) == ".":
                    raise
                candidate = candidate.parent


@router.post("/analyze", response_model=StartAnalysisResponse)
def analyze_recording_file(
    payload: AnalyzeFileRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> StartAnalysisResponse:
    rec_dir = get_validated_recording_dir(db, settings)
    roots = get_effective_recording_roots(db, settings, rec_dir)
    batch = ensure_projects_for_paths(
        db,
        rec_dir,
        roots,
        [payload.relative_path],
        settings=settings,
    )
    created_new = batch.created_count > 0
    project_id = batch.projects[0].id
    try:
        run, reused, msg = start_project_analysis(
            db,
            settings,
            project_id,
            force_reanalyze=payload.force_reanalyze,
            model_profile=payload.model_profile,
            device_preference=payload.device_preference,
        )
    except Exception:
        if created_new:
            db.rollback()
            delete_project_record(db, project_id)
        raise

    return StartAnalysisResponse(
        project_id=project_id,
        run=to_analysis_run_out(run),
        reused_cache=reused,
        message=msg,
    )


@router.post("/analyze-batch", response_model=list[StartAnalysisResponse])
def analyze_recording_files_batch(
    payload: AnalyzeFilesBatchRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> list[StartAnalysisResponse]:
    rec_dir = get_validated_recording_dir(db, settings)
    roots = get_effective_recording_roots(db, settings, rec_dir)
    batch = ensure_projects_for_paths(
        db,
        rec_dir,
        roots,
        payload.relative_paths,
        settings=settings,
    )
    responses: list[StartAnalysisResponse] = []
    for proj in batch.projects:
        try:
            run, reused, msg = start_project_analysis(
                db,
                settings,
                proj.id,
                force_reanalyze=payload.force_reanalyze,
            )
            responses.append(
                StartAnalysisResponse(
                    project_id=proj.id,
                    run=to_analysis_run_out(run),
                    reused_cache=reused,
                    message=msg,
                )
            )
        except ValueError:
            continue
    return responses
