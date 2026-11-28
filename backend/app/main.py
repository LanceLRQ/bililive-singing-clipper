from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy import inspect

from app.api import analysis, auth, exports, files, media, projects, segments, system
from app.api import settings as settings_router
from app.config import get_settings
from app.db.session import get_engine, get_session_factory
from app.security.auth import bootstrap_admin_user
from app.security.path_guard import PathSecurityError
from app.services.settings_service import ensure_default_settings


def initialize_app_state() -> None:
    """Seed default admin user and settings once tables have been migrated."""
    cfg = get_settings()
    engine = get_engine()
    inspector = inspect(engine)
    if not inspector.has_table("users"):
        return
    session = get_session_factory()()
    try:
        bootstrap_admin_user(session, cfg)
        if inspector.has_table("system_settings"):
            ensure_default_settings(session, cfg)
    finally:
        session.close()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    initialize_app_state()
    yield


def create_app() -> FastAPI:
    cfg = get_settings()
    application = FastAPI(title=cfg.app_name, version="0.1.0", lifespan=lifespan)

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
