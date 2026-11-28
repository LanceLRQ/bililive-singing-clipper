from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "bililive-singing-clipper"
    database_url: str = "sqlite:///./bililive_clipper_dev.db"
    redis_url: str = "redis://localhost:6379/0"

    desktop_mode: bool = False
    task_executor: Literal["celery", "local"] = "celery"
    desktop_auth_token: str = ""
    allow_any_local_dirs: bool = False
    ffmpeg_path: str = ""
    ffprobe_path: str = ""

    secret_key: str = "dev-only-change-before-production"
    jwt_algorithm: str = "HS256"
    jwt_expire_hours: int = 168
    cookie_name: str = "bsc_session"
    cookie_secure: bool = False

    admin_username: str = "admin"
    admin_password: str = "admin123456"

    allowed_recording_roots: str = "/data/recordings"
    allowed_export_roots: str = "/data/exports"
    default_recording_dir: str = "/data/recordings"
    default_export_dir: str = "/data/exports"
    app_cache_dir: str = "/data/cache"
    model_cache_dir: str = "/models"
    bundled_models_dir: str = ""

    ai_device: str = "auto"
    ai_model_profile: str = "smad_plus_ast_selective"
    hf_endpoint: str = "https://hf-mirror.com"
    auto_clip_min_duration_sec: int = 120
    auto_clip_max_duration_sec: int = 300

    @property
    def effective_redis_url(self) -> str | None:
        return None if self.task_executor == "local" else self.redis_url.strip() or None

    @property
    def recording_roots(self) -> list[Path]:
        return _parse_root_paths(self.allowed_recording_roots)

    @property
    def export_roots(self) -> list[Path]:
        return _parse_root_paths(self.allowed_export_roots)


def _parse_root_paths(raw: str) -> list[Path]:
    roots: list[Path] = []
    for item in raw.split(","):
        cleaned = item.strip()
        if cleaned:
            roots.append(Path(cleaned))
    return roots


@lru_cache
def get_settings() -> Settings:
    return Settings()
