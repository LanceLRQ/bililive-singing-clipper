import hmac

from fastapi import Depends, HTTPException, Query, Request, status
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.db.models import User, UserRole
from app.db.session import get_db
from app.security.auth import AuthError, bootstrap_admin_user, decode_access_token


def _authenticate_desktop_token(token: str, db: Session, settings: Settings) -> User | None:
    if not settings.desktop_mode or not settings.desktop_auth_token:
        return None
    if not hmac.compare_digest(token.encode(), settings.desktop_auth_token.encode()):
        return None
    return bootstrap_admin_user(db, settings)


def get_current_user(
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    token = request.cookies.get(settings.cookie_name)
    if not token:
        auth_header = request.headers.get("Authorization", "")
        if auth_header.lower().startswith("bearer "):
            token = auth_header[7:].strip()
            if user := _authenticate_desktop_token(token, db, settings):
                return user

    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        )

    try:
        payload = decode_access_token(token, settings)
        user_id = int(payload["sub"])
    except (AuthError, KeyError, TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session",
        ) from exc

    user = db.get(User, user_id)
    if user is None or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Account is unavailable",
        )
    return user


def get_media_user(
    request: Request,
    access_token: str | None = Query(default=None),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> User:
    if (
        access_token
        and settings.desktop_mode
        and not request.cookies.get(settings.cookie_name)
        and not request.headers.get("Authorization")
    ):
        if user := _authenticate_desktop_token(access_token, db, settings):
            return user
    return get_current_user(request, db, settings)


def require_admin(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != UserRole.ADMIN.value:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator privileges required",
        )
    return current_user
