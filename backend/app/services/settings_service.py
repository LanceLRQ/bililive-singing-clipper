from pathlib import Path
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import SystemSetting
from app.schemas import DirectorySettingsPayload
from app.security.path_guard import (
    PathSecurityError,
    validate_export_dir,
    validate_recording_dir,
)
from app.services.recording_parser import (
    DEFAULT_RECORDING_DIR_PATTERN,
    DEFAULT_RECORDING_FILENAME_PATTERN,
    validate_regex_pattern,
)

APP_SETTINGS_KEY = "app_settings"


def default_app_settings(settings: Settings) -> dict[str, Any]:
    return {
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
    return merged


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
    current = get_app_settings(db, settings)

    target_rec_str = (
        payload.recording_dir.strip()
        if payload.recording_dir is not None
        else str(current["recording_dir"])
    )
    target_exp_str = (
        payload.export_dir.strip()
        if payload.export_dir is not None
        else str(current["export_dir"])
    )

    validated_rec: Path | None = None
    if payload.recording_dir is not None:
        validated_rec = validate_recording_dir(target_rec_str, settings.recording_roots)
        current["recording_dir"] = str(validated_rec)
    else:
        existing_rec = Path(target_rec_str)
        if existing_rec.exists():
            validated_rec = existing_rec

    if payload.export_dir is not None:
        validated_exp = validate_export_dir(
            target_exp_str, settings.export_roots, recording_dir=validated_rec
        )
        current["export_dir"] = str(validated_exp)
    elif payload.recording_dir is not None and validated_rec is not None:
        # Ensure newly changed recording_dir does not overlap existing export_dir.
        existing_exp = Path(target_exp_str)
        if existing_exp.exists():
            exp_resolved = existing_exp.resolve(strict=True)
            if (
                exp_resolved == validated_rec
                or exp_resolved.is_relative_to(validated_rec)
                or validated_rec.is_relative_to(exp_resolved)
            ):
                raise PathSecurityError(
                    "Recording directory cannot overlap with current export directory",
                    status_code=400,
                )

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
    return current


def get_validated_recording_dir(db: Session, settings: Settings) -> Path:
    app_cfg = get_app_settings(db, settings)
    return validate_recording_dir(str(app_cfg["recording_dir"]), settings.recording_roots)


def get_validated_export_dir(db: Session, settings: Settings) -> Path:
    app_cfg = get_app_settings(db, settings)
    rec_raw = str(app_cfg["recording_dir"])
    rec_path = Path(rec_raw) if rec_raw else None
    return validate_export_dir(
        str(app_cfg["export_dir"]), settings.export_roots, recording_dir=rec_path
    )
