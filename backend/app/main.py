from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import inspect
from sqlalchemy.orm import sessionmaker

from app.api import analysis, auth, exports, files, media, projects, segments, system
from app.api import settings as settings_router
from app.config import Settings, get_settings
from app.db.session import create_db_engine, get_db, get_session_factory
from app.security.auth import bootstrap_admin_user
from app.security.path_guard import PathSecurityError
from app.services.local_runner import (
    get_existing_local_runner,
    get_local_runner,
    reset_shutdown_event,
)
from app.services.model_manager import get_model_download_manager
from app.services.recovery import mark_interrupted_desktop_tasks_failed
from app.services.settings_service import ensure_default_settings, sync_runtime_media_overrides
from app.services.subprocess_registry import terminate_all_subprocesses


def initialize_app_state(cfg: Settings | None = None, session_factory=None) -> None:
    """Seed the migrated database and retire interrupted desktop tasks."""
    cfg = cfg or get_settings()
    with (session_factory or get_session_factory())() as session:
        inspector = inspect(session.get_bind())
        if not inspector.has_table("users"):
            return
        bootstrap_admin_user(session, cfg)
        if inspector.has_table("system_settings"):
            app_cfg = ensure_default_settings(session, cfg)
            sync_runtime_media_overrides(app_cfg, cfg)
        if cfg.desktop_mode and inspector.has_table("analysis_runs"):
            mark_interrupted_desktop_tasks_failed(session)


def create_app(settings_override: Settings | None = None) -> FastAPI:
    cfg = settings_override or get_settings()
    factory = None
    engine = None
    if settings_override is not None:
        engine = create_db_engine(cfg.database_url)
        factory = sessionmaker(engine, autoflush=False, expire_on_commit=False)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        reset_shutdown_event()
        try:
            initialize_app_state(cfg, factory)
            if factory is not None and cfg.task_executor == "local":
                get_local_runner(settings=cfg, session_factory=factory)
            yield
        finally:
            try:
                get_model_download_manager().cancel_download()
                if cfg.task_executor == "local" and (runner := get_existing_local_runner()):
                    runner.shutdown_and_cancel()
            finally:
                terminate_all_subprocesses()
                if engine is not None:
                    engine.dispose()

    application = FastAPI(title=cfg.app_name, version="0.1.0", lifespan=lifespan)
    if factory is not None:

        def overridden_db():
            with factory() as session:
                yield session

        application.dependency_overrides[get_db] = overridden_db
        application.dependency_overrides[get_settings] = lambda: cfg

    if cfg.desktop_mode:
        application.add_middleware(
            CORSMiddleware,
            allow_origins=[
                "tauri://localhost",
                "http://tauri.localhost",
                "https://tauri.localhost",
                "http://localhost:5173",
                "http://127.0.0.1:5173",
            ],
            allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=["Content-Range", "Accept-Ranges", "Content-Length", "Content-Type"],
        )

    @application.exception_handler(PathSecurityError)
    async def path_security_exception_handler(
        _request: Request, exc: PathSecurityError
    ) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})

    application.include_router(system.router)
    application.include_router(auth.router)
    application.include_router(settings_router.router)
    application.include_router(files.router)
    application.include_router(projects.router)
    application.include_router(media.router)
    application.include_router(analysis.router)
    application.include_router(segments.router)
    application.include_router(exports.router)
    return application


app = create_app()
