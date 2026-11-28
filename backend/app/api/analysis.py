from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import Settings, get_settings
from app.db.models import AnalysisRun, DetectionSegment, Project, TaskLog, User
from app.db.session import get_db
from app.schemas import (
    AnalysisCompareResponse,
    AnalysisRunOut,
    BatchAnalyzeRequest,
    DetectionSegmentOut,
    RestoreEditsRequest,
    StartAnalysisRequest,
    StartAnalysisResponse,
    TaskLogOut,
)
from app.services.analysis_service import (
    compare_analysis_runs,
    resolve_auto_clip_bounds,
    restore_edits_from_run,
    start_project_analysis,
    to_analysis_run_out,
)

router = APIRouter(prefix="/api/projects", tags=["analysis"])


@router.post("/{project_id}/analyze", response_model=StartAnalysisResponse)
def analyze_project(
    project_id: int,
    payload: StartAnalysisRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> StartAnalysisResponse:
    try:
        run, reused, msg = start_project_analysis(
            db,
            settings,
            project_id,
            force_reanalyze=payload.force_reanalyze,
            model_profile=payload.model_profile,
            device_preference=payload.device_preference,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc

    return StartAnalysisResponse(
        project_id=project_id,
        run=to_analysis_run_out(run),
        reused_cache=reused,
        message=msg,
    )


@router.post("/analyze-batch", response_model=list[StartAnalysisResponse])
def analyze_projects_batch(
    payload: BatchAnalyzeRequest,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> list[StartAnalysisResponse]:
    responses: list[StartAnalysisResponse] = []
    for pid in payload.project_ids:
        try:
            run, reused, msg = start_project_analysis(
                db,
                settings,
                pid,
                force_reanalyze=payload.force_reanalyze,
            )
            responses.append(
                StartAnalysisResponse(
                    project_id=pid,
                    run=to_analysis_run_out(run),
                    reused_cache=reused,
                    message=msg,
                )
            )
        except ValueError:
            continue
    return responses


@router.get("/{project_id}/analysis-runs", response_model=list[AnalysisRunOut])
def list_analysis_runs(
    project_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[AnalysisRunOut]:
    if db.get(Project, project_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Project not found")
    runs = db.scalars(
        select(AnalysisRun)
        .where(AnalysisRun.project_id == project_id)
        .order_by(AnalysisRun.version.desc())
    ).all()
    return [to_analysis_run_out(r) for r in runs]


@router.get(
    "/{project_id}/analysis-runs/compare",
    response_model=AnalysisCompareResponse,
)
def compare_runs(
    project_id: int,
    base_run_id: int = Query(...),
    target_run_id: int = Query(...),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AnalysisCompareResponse:
    try:
        return compare_analysis_runs(db, project_id, base_run_id, target_run_id)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc


@router.get(
    "/{project_id}/analysis-runs/{run_id}/segments",
    response_model=list[DetectionSegmentOut],
)
def get_run_detection_segments(
    project_id: int,
    run_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DetectionSegmentOut]:
    run = db.get(AnalysisRun, run_id)
    if run is None or run.project_id != project_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Analysis run not found")
    segs = db.scalars(
        select(DetectionSegment)
        .where(DetectionSegment.analysis_run_id == run_id)
        .order_by(DetectionSegment.segment_index.asc())
    ).all()
    return [
        DetectionSegmentOut(
            id=s.id,
            segment_index=s.segment_index,
            start_ms=s.start_ms,
            end_ms=s.end_ms,
            label=s.label,
            confidence=s.confidence,
            model_name=s.model_name,
            needs_review=s.needs_review,
        )
        for s in segs
    ]


@router.post("/{project_id}/analysis-runs/{run_id}/restore-edits")
def restore_edits(
    project_id: int,
    run_id: int,
    payload: RestoreEditsRequest | None = Body(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict:
    min_req = payload.min_duration_sec if payload else None
    max_req = payload.max_duration_sec if payload else None
    try:
        used_min, used_max = resolve_auto_clip_bounds(
            db, settings, min_duration_sec=min_req, max_duration_sec=max_req
        )
        restored_count = restore_edits_from_run(
            db,
            project_id,
            run_id,
            current_user.id,
            settings=settings,
            min_duration_sec=used_min,
            max_duration_sec=used_max,
        )
    except ValueError as exc:
        msg = str(exc)
        code = (
            status.HTTP_400_BAD_REQUEST
            if "时长" in msg
            else status.HTTP_404_NOT_FOUND
        )
        raise HTTPException(status_code=code, detail=msg) from exc
    return {
        "restored_count": restored_count,
        "min_duration_sec": used_min,
        "max_duration_sec": used_max,
    }


@router.post("/{project_id}/analysis-runs/{run_id}/cancel")
def cancel_analysis_run(
    project_id: int,
    run_id: int,
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    run = db.get(AnalysisRun, run_id)
    if run is None or run.project_id != project_id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Analysis run not found")
    if run.status in ("queued", "running"):
        run.status = "cancelled"
        project = db.get(Project, project_id)
        if project is not None and not project.active_analysis_run_id:
            project.status = "unanalyzed"
        db.commit()
    return {"status": run.status}


@router.get("/{project_id}/task-logs", response_model=list[TaskLogOut])
def get_project_task_logs(
    project_id: int,
    limit: int = Query(default=50, ge=1, le=200),
    _user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[TaskLogOut]:
    rows = db.scalars(
        select(TaskLog)
        .where(TaskLog.project_id == project_id)
        .order_by(TaskLog.created_at.desc())
        .limit(limit)
    ).all()
    return [
        TaskLogOut(
            id=r.id,
            task_type=r.task_type,
            celery_task_id=r.celery_task_id,
            level=r.level,
            message=r.message,
            created_at=r.created_at,
        )
        for r in rows
    ]
