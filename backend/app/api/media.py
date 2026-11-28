from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import Settings, get_settings
from app.db.models import Project, SourceFile, TaskLog, User
from app.db.session import get_db
from app.schemas import WaveformResponse
from app.security.path_guard import resolve_subpath
from app.services.media_stream import stream_video_response
from app.services.settings_service import get_validated_recording_dir
from app.services.waveform import (
    DEFAULT_WINDOW_MS,
    extract_waveform_envelope,
    get_waveform_cache_path,
    load_cached_waveform,
)

router = APIRouter(prefix="/api/projects", tags=["media"])


def _resolve_project_source(
    db: Session, settings: Settings, project_id: int
) -> tuple[Project, SourceFile, Path]:
    row = (
        db.query(Project, SourceFile)
        .join(SourceFile, Project.source_file_id == SourceFile.id)
        .filter(Project.id == project_id)
        .first()
    )
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    project, sf = row
    rec_dir = get_validated_recording_dir(db, settings)
    resolved, _ = resolve_subpath(
        rec_dir, sf.relative_path, settings.recording_roots, must_exist=True, require_file=True
    )
    return project, sf, resolved


@router.api_route("/{project_id}/stream", methods=["GET", "HEAD"])
def stream_project_video(
    project_id: int,
    request: Request,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    _, _, resolved_path = _resolve_project_source(db, settings, project_id)
    range_header = request.headers.get("range")
    return stream_video_response(
        resolved_path,
        range_header,
        head_only=request.method == "HEAD",
    )


@router.get("/{project_id}/waveform", response_model=WaveformResponse)
def get_project_waveform(
    project_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> WaveformResponse:
    _, sf, resolved_path = _resolve_project_source(db, settings, project_id)
    stat = resolved_path.stat()
    cache_path = (
        Path(sf.waveform_path)
        if sf.waveform_path
        else get_waveform_cache_path(settings.app_cache_dir, sf.id)
    )
    cached = load_cached_waveform(cache_path, int(stat.st_size), int(stat.st_mtime_ns))
    if cached is None:
        return WaveformResponse(
            status="missing",
            window_ms=DEFAULT_WINDOW_MS,
            sample_count=0,
            duration_ms=sf.duration_ms or 0,
            peaks=[],
        )
    return WaveformResponse(
        status="ready",
        window_ms=int(cached["window_ms"]),
        sample_count=int(cached["sample_count"]),
        duration_ms=int(cached["duration_ms"]),
        peaks=list(cached["peaks"]),
    )


@router.post("/{project_id}/waveform", response_model=WaveformResponse)
def build_project_waveform(
    project_id: int,
    sync: bool = Query(default=False),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> WaveformResponse:
    project, sf, resolved_path = _resolve_project_source(db, settings, project_id)
    stat = resolved_path.stat()
    cache_path = get_waveform_cache_path(settings.app_cache_dir, sf.id)
    cached = load_cached_waveform(cache_path, int(stat.st_size), int(stat.st_mtime_ns))
    if cached is not None:
        if sf.waveform_path != str(cache_path):
            sf.waveform_path = str(cache_path)
            db.commit()
        return WaveformResponse(
            status="ready",
            window_ms=int(cached["window_ms"]),
            sample_count=int(cached["sample_count"]),
            duration_ms=int(cached["duration_ms"]),
            peaks=list(cached["peaks"]),
        )

    if sync:
        try:
            data = extract_waveform_envelope(
                resolved_path,
                cache_path,
                window_ms=DEFAULT_WINDOW_MS,
                source_size=int(stat.st_size),
                source_mtime_ns=int(stat.st_mtime_ns),
            )
        except RuntimeError as exc:
            db.add(
                TaskLog(
                    task_type="waveform",
                    project_id=project.id,
                    level="error",
                    message=str(exc),
                )
            )
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
            ) from exc

        sf.waveform_path = str(cache_path)
        db.add(
            TaskLog(
                task_type="waveform",
                project_id=project.id,
                level="info",
                message=f"生成波形成功（{data['sample_count']} 个采样窗口）",
            )
        )
        db.commit()
        return WaveformResponse(
            status="ready",
            window_ms=int(data["window_ms"]),
            sample_count=int(data["sample_count"]),
            duration_ms=int(data["duration_ms"]),
            peaks=list(data["peaks"]),
        )

    from app.workers.tasks import generate_waveform_task

    async_res = generate_waveform_task.delay(project.id)
    db.add(
        TaskLog(
            task_type="waveform",
            celery_task_id=async_res.id,
            project_id=project.id,
            level="info",
            message="已提交后台波形生成任务",
        )
    )
    db.commit()
    return WaveformResponse(
        status="queued",
        window_ms=DEFAULT_WINDOW_MS,
        sample_count=0,
        duration_ms=sf.duration_ms or 0,
        peaks=[],
    )
