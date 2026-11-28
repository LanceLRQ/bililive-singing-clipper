import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta

import jwt
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import Settings
from app.db.models import User, UserRole


class AuthError(Exception):
    """Raised when credentials or tokens fail verification."""


def hash_password(password: str) -> str:
    """Hash a password with scrypt using a per-user random salt."""
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("ascii"),
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )
    return f"scrypt${salt}${derived.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a password against a stored scrypt hash in constant time."""
    parts = stored_hash.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    _, salt, expected_hex = parts
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("ascii"),
        n=2**14,
        r=8,
        p=1,
        dklen=32,
    )
    return hmac.compare_digest(derived.hex(), expected_hex)


def create_access_token(user: User, settings: Settings) -> str:
    """Issue a signed JWT carrying subject ID, username, and role."""
    now = datetime.now(UTC)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=settings.jwt_expire_hours)).timestamp()),
    }
    return jwt.encode(payload, settings.secret_key, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str, settings: Settings) -> dict:
    """Decode and validate an access token."""
    try:
        return jwt.decode(
            token,
            settings.secret_key,
            algorithms=[settings.jwt_algorithm],
        )
    except jwt.PyJWTError as exc:
        raise AuthError("Invalid or expired session token") from exc


def authenticate_user(db: Session, username: str, password: str) -> User | None:
    """Authenticate an active user by username and password."""
    user = db.scalar(select(User).where(User.username == username))
    if user is None or not user.is_active:
        return None
    if not verify_password(password, user.password_hash):
        return None
    return user


def bootstrap_admin_user(db: Session, settings: Settings) -> User:
    """Create the initial admin account from environment settings if absent."""
    admins = select(User).where(User.role == UserRole.ADMIN.value)
    if settings.desktop_mode:
        admins = admins.where(User.is_active.is_(True)).order_by(User.id)
    existing_admin = db.scalar(admins.limit(1))
    if existing_admin is not None:
        return existing_admin

    username = settings.admin_username
    password = settings.admin_password
    if settings.desktop_mode and db.scalar(select(User.id).where(User.username == username)):
        # 保留禁用账号的状态，给经过宿主认证的桌面会话创建独立身份。
        username = f"desktop-{secrets.token_hex(12)}"
        password = secrets.token_urlsafe(32)
    user = User(
        username=username,
        password_hash=hash_password(password),
        role=UserRole.ADMIN.value,
        is_active=True,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user
