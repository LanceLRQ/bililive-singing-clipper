from contextlib import suppress
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import AnalysisRun, ExportJob, SystemSetting
from app.schemas import DirectorySettingsPayload
from app.security.path_guard import (
    PathSecurityError,
    assert_separate_dirs,
    effective_roots,
    validate_export_dir,
    validate_recording_dir,
)
from app.services.media_probe import set_runtime_media_overrides, validate_media_binary
from app.services.model_manager import normalize_hf_endpoint
from app.services.recording_parser import (
    DEFAULT_RECORDING_DIR_PATTERN,
    DEFAULT_RECORDING_FILENAME_PATTERN,
    validate_regex_pattern,
)

APP_SETTINGS_KEY = "app_settings"


def is_desktop_free_paths(settings: Settings) -> bool:
    return settings.desktop_mode or settings.allow_any_local_dirs


def get_effective_recording_roots(
    db: Session, settings: Settings, rec_dir: Path | None = None
) -> list[Path]:
    if not is_desktop_free_paths(settings):
        return settings.recording_roots
    return effective_roots(
        rec_dir or get_validated_recording_dir(db, settings), settings.recording_roots,
        allow_any_root=True,
    )


def get_effective_export_roots(
    db: Session, settings: Settings, exp_dir: Path | None = None
) -> list[Path]:
    if not is_desktop_free_paths(settings):
        return settings.export_roots
    return effective_roots(
        exp_dir or get_validated_export_dir(db, settings), settings.export_roots,
        allow_any_root=True,
    )


def default_app_settings(settings: Settings) -> dict[str, Any]:
    return {
        "onboarding_completed": not settings.desktop_mode,
        "hf_endpoint": settings.hf_endpoint,
        "ffmpeg_path": "",
        "ffprobe_path": "",
        "recording_dir": settings.default_recording_dir,
        "export_dir": settings.default_export_dir,
        "export_subfolder_mode": "timestamp_group",
        "export_naming_template": "{index:02d}_{title}",
        "export_conflict_policy": "rename",
        "ai_model_profile": settings.ai_model_profile,
        "ai_device_preference": settings.ai_device,
        "auto_clip_min_duration_sec": settings.auto_clip_min_duration_sec,
        "auto_clip_max_duration_sec": settings.auto_clip_max_duration_sec,
        "recording_filename_pattern": DEFAULT_RECORDING_FILENAME_PATTERN,
        "recording_dir_pattern": DEFAULT_RECORDING_DIR_PATTERN,
    }


def get_app_settings(db: Session, settings: Settings) -> dict[str, Any]:
    """Load persisted settings merged with defaults."""
    merged = default_app_settings(settings)
    row = db.get(SystemSetting, APP_SETTINGS_KEY)
    if row is not None and isinstance(row.value, dict):
        for key, value in row.value.items():
            if value is not None:
                merged[key] = value
        if not settings.desktop_mode:
            merged["onboarding_completed"] = True
        elif "onboarding_completed" not in row.value:
            merged["onboarding_completed"] = all(
                str(row.value.get(key) or "").strip() for key in ("recording_dir", "export_dir")
            )
    return merged


def sync_runtime_media_overrides(app_cfg: dict[str, Any], settings: Settings) -> None:
    if settings.desktop_mode:
        set_runtime_media_overrides(
            str(app_cfg.get("ffmpeg_path") or ""), str(app_cfg.get("ffprobe_path") or "")
        )


def ensure_default_settings(db: Session, settings: Settings) -> dict[str, Any]:
    row = db.get(SystemSetting, APP_SETTINGS_KEY)
    if row is None:
        initial = default_app_settings(settings)
        db.add(SystemSetting(key=APP_SETTINGS_KEY, value=initial))
        db.commit()
        return initial
    return get_app_settings(db, settings)


def update_app_settings(
    db: Session,
    settings: Settings,
    payload: DirectorySettingsPayload,
    user_id: int,
) -> dict[str, Any]:
    """Validate directory boundaries and persist updated settings."""
    previous = get_app_settings(db, settings)
    current = previous.copy()

    if not settings.desktop_mode and (payload.ffmpeg_path or payload.ffprobe_path):
        raise HTTPException(403, "仅桌面模式支持自定义 FFmpeg 路径")
    if settings.desktop_mode and payload.onboarding_completed is not None:
        current["onboarding_completed"] = payload.onboarding_completed

    target_rec_str = (
        payload.recording_dir.strip()
        if payload.recording_dir is not None
        else str(current["recording_dir"]).strip()
    )
    target_exp_str = (
        payload.export_dir.strip()
        if payload.export_dir is not None
        else str(current["export_dir"]).strip()
    )

    allow_any_root = is_desktop_free_paths(settings)
    validated_rec = Path(target_rec_str) if target_rec_str else None
    if payload.recording_dir is not None:
        validated_rec = validate_recording_dir(
            target_rec_str, settings.recording_roots, allow_any_root=allow_any_root
        )
        current["recording_dir"] = str(validated_rec)

    if payload.export_dir is not None:
        validated_exp = validate_export_dir(
            target_exp_str, settings.export_roots, recording_dir=validated_rec,
            allow_any_root=allow_any_root,
        )
        current["export_dir"] = str(validated_exp)
    elif payload.recording_dir is not None and target_exp_str:
        existing_exp = Path(target_exp_str)
        if existing_exp.exists():
            assert_separate_dirs(validated_rec, existing_exp.resolve(strict=True))

    if settings.desktop_mode:
        changed_dirs = {
            key for key in ("recording_dir", "export_dir")
            if current[key] != previous[key]
            and (not previous[key].strip() or Path(previous[key]).resolve() != Path(current[key]))
        }
        active = ("queued", "running")
        if "recording_dir" in changed_dirs and db.scalar(
            select(AnalysisRun.id).where(AnalysisRun.status.in_(active)).limit(1)
        ):
            raise HTTPException(409, "有识别任务正在排队或运行，完成或取消后才能更换录制目录")
        if changed_dirs and db.scalar(
            select(ExportJob.id).where(ExportJob.status.in_(active)).limit(1)
        ):
            raise HTTPException(409, "有导出任务正在排队或运行，完成或取消后才能更换录制或切片目录")

    for field in (
        "export_subfolder_mode",
        "export_naming_template",
        "export_conflict_policy",
        "ai_model_profile",
        "ai_device_preference",
        "auto_clip_min_duration_sec",
        "auto_clip_max_duration_sec",
        "recording_filename_pattern",
        "recording_dir_pattern",
    ):
        val = getattr(payload, field)
        if val is not None:
            current[field] = (
                val.strip() if isinstance(val, str) and field.endswith("_pattern") else val
            )

    try:
        if payload.hf_endpoint is not None:
            current["hf_endpoint"] = normalize_hf_endpoint(
                payload.hf_endpoint, default=settings.hf_endpoint
            )
        if payload.ffmpeg_path is not None:
            current["ffmpeg_path"] = ""
            if payload.ffmpeg_path:
                ffmpeg = validate_media_binary(payload.ffmpeg_path, "ffmpeg")
                current["ffmpeg_path"] = str(ffmpeg)
                if payload.ffprobe_path is None and (
                    Path(payload.ffmpeg_path).is_dir() or not current["ffprobe_path"]
                ):
                    with suppress(ValueError):
                        probe = validate_media_binary(str(ffmpeg.parent), "ffprobe")
                        current["ffprobe_path"] = str(probe)
        if payload.ffprobe_path is not None:
            current["ffprobe_path"] = (
                str(validate_media_binary(payload.ffprobe_path, "ffprobe"))
                if payload.ffprobe_path else ""
            )
        validate_regex_pattern(
            str(current.get("recording_filename_pattern") or ""), field_label="文件名解析"
        )
        validate_regex_pattern(
            str(current.get("recording_dir_pattern") or ""), field_label="目录解析"
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    min_sec = int(current["auto_clip_min_duration_sec"])
    max_sec = int(current["auto_clip_max_duration_sec"])
    if max_sec < min_sec:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="自动剪辑最大时长不能小于最小时长",
        )

    row = db.get(SystemSetting, APP_SETTINGS_KEY)
    if row is None:
        row = SystemSetting(key=APP_SETTINGS_KEY, value=current, updated_by=user_id)
        db.add(row)
    else:
        row.value = dict(current)
        row.updated_by = user_id
    db.commit()
    sync_runtime_media_overrides(current, settings)
    return current


def get_validated_recording_dir(db: Session, settings: Settings) -> Path:
    path = str(get_app_settings(db, settings)["recording_dir"]).strip()
    if not path:
        raise PathSecurityError("尚未配置录制目录，请先前往系统设置或首页选择目录", status_code=400)
    return validate_recording_dir(
        path, settings.recording_roots, allow_any_root=is_desktop_free_paths(settings)
    )


def get_validated_export_dir(db: Session, settings: Settings) -> Path:
    app_cfg = get_app_settings(db, settings)
    path = str(app_cfg["export_dir"]).strip()
    if not path:
        raise PathSecurityError("尚未配置切片目录，请先选择导出输出目录", status_code=400)
    rec_raw = str(app_cfg["recording_dir"]).strip()
    rec_path = Path(rec_raw) if rec_raw else None
    return validate_export_dir(
        path, settings.export_roots, recording_dir=rec_path,
        allow_any_root=is_desktop_free_paths(settings),
    )
