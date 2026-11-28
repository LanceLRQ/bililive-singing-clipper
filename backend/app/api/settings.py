from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.api.deps import get_current_user, require_admin
from app.config import Settings, get_settings
from app.db.models import User, UserRole
from app.db.session import get_db
from app.schemas import (
    DirectoryBrowseResponse,
    DirectorySettingsPayload,
    SettingsOut,
    TestRecordingPatternRequest,
    TestRecordingPatternResponse,
    ValidateDirRequest,
    ValidateDirResponse,
)
from app.security.path_guard import (
    PathSecurityError,
    assert_separate_dirs,
    validate_export_dir,
    validate_recording_dir,
)
from app.services.file_browser import browse_admin_roots
from app.services.recording_parser import CompiledRecordingRules, validate_regex_pattern
from app.services.settings_service import (
    get_app_settings,
    is_desktop_free_paths,
    update_app_settings,
)

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _format_settings(app_cfg: dict, settings: Settings, is_admin: bool) -> SettingsOut:
    show_media_paths = settings.desktop_mode and is_admin
    return SettingsOut(
        onboarding_completed=app_cfg["onboarding_completed"],
        hf_endpoint=app_cfg["hf_endpoint"],
        ffmpeg_path=app_cfg["ffmpeg_path"] if show_media_paths else "",
        ffprobe_path=app_cfg["ffprobe_path"] if show_media_paths else "",
        can_manage_paths=is_admin,
        desktop_mode=settings.desktop_mode,
        allow_any_local_dirs=settings.allow_any_local_dirs,
        recording_dir=str(app_cfg["recording_dir"]) if is_admin else None,
        export_dir=str(app_cfg["export_dir"]) if is_admin else None,
        allowed_recording_roots=[str(p) for p in settings.recording_roots] if is_admin else [],
        allowed_export_roots=[str(p) for p in settings.export_roots] if is_admin else [],
        export_subfolder_mode=str(app_cfg["export_subfolder_mode"]),
        export_naming_template=str(app_cfg["export_naming_template"]),
        export_conflict_policy=str(app_cfg["export_conflict_policy"]),
        ai_model_profile=str(app_cfg["ai_model_profile"]),
        ai_device_preference=str(app_cfg["ai_device_preference"]),
        auto_clip_min_duration_sec=int(app_cfg["auto_clip_min_duration_sec"]),
        auto_clip_max_duration_sec=int(app_cfg["auto_clip_max_duration_sec"]),
        recording_filename_pattern=str(app_cfg.get("recording_filename_pattern") or ""),
        recording_dir_pattern=str(app_cfg.get("recording_dir_pattern") or ""),
    )


@router.get("", response_model=SettingsOut)
def read_settings(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SettingsOut:
    app_cfg = get_app_settings(db, settings)
    return _format_settings(app_cfg, settings, current_user.role == UserRole.ADMIN.value)


@router.put("", response_model=SettingsOut)
def save_settings(
    payload: DirectorySettingsPayload,
    admin_user: User = Depends(require_admin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> SettingsOut:
    updated = update_app_settings(db, settings, payload, admin_user.id)
    return _format_settings(updated, settings, is_admin=True)


@router.post("/validate-dir", response_model=ValidateDirResponse)
def validate_directory(
    payload: ValidateDirRequest,
    _admin: User = Depends(require_admin),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> ValidateDirResponse:
    app_cfg = get_app_settings(db, settings)
    allow_any_root = is_desktop_free_paths(settings)
    try:
        if payload.kind == "recording":
            rec_dir = validate_recording_dir(
                payload.path, settings.recording_roots, allow_any_root=allow_any_root
            )
            exp_raw = str(app_cfg["export_dir"]).strip()
            if exp_raw and Path(exp_raw).exists():
                assert_separate_dirs(rec_dir, Path(exp_raw).resolve(strict=True))
            return ValidateDirResponse(
                valid=True,
                message=(
                    "录制目录验证通过（可读）" if allow_any_root
                    else "录制目录验证通过（路径在允许根目录内且可读）"
                ),
                readable=True,
            )
        rec_raw = str(app_cfg["recording_dir"]).strip()
        validate_export_dir(
            payload.path, settings.export_roots, recording_dir=Path(rec_raw) if rec_raw else None,
            allow_any_root=allow_any_root,
        )
        return ValidateDirResponse(
            valid=True,
            message=(
                "切片目录验证通过（可写）" if allow_any_root
                else "切片目录验证通过（路径在允许根目录内且具备写权限）"
            ),
            writable=True,
        )
    except PathSecurityError as exc:
        return ValidateDirResponse(
            valid=False,
            message=str(exc),
            readable=False if payload.kind == "recording" else None,
            writable=False if payload.kind == "export" else None,
        )


@router.get("/browse-roots", response_model=DirectoryBrowseResponse)
def browse_roots(
    kind: Literal["recording", "export"] = Query(...),
    path: str | None = Query(default=None),
    _admin: User = Depends(require_admin),
    settings: Settings = Depends(get_settings),
) -> DirectoryBrowseResponse:
    roots = settings.recording_roots if kind == "recording" else settings.export_roots
    return browse_admin_roots(
        kind=kind, allowed_roots=roots, target_path=path,
        allow_any_root=is_desktop_free_paths(settings),
    )


@router.post("/test-recording-pattern", response_model=TestRecordingPatternResponse)
def test_recording_pattern(
    payload: TestRecordingPatternRequest,
    _user: User = Depends(get_current_user),
) -> TestRecordingPatternResponse:
    try:
        file_re = validate_regex_pattern(payload.filename_pattern, field_label="文件名解析")
        dir_re = validate_regex_pattern(payload.dir_pattern, field_label="目录解析")
    except ValueError as exc:
        return TestRecordingPatternResponse(valid=False, error=str(exc), parsed=None)

    rules = CompiledRecordingRules(file_re=file_re, dir_re=dir_re)
    return TestRecordingPatternResponse(
        valid=True,
        error=None,
        parsed=rules.parse_sample_path(payload.sample_path),
    )
