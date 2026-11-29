from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session, sessionmaker

from app.api.deps import get_db
from app.config import Settings, get_settings
from app.db.models import Base, User, UserRole
from app.db.session import create_db_engine
from app.main import create_app
from app.security.auth import hash_password
from app.services.settings_service import ensure_default_settings


@pytest.fixture()
def sandbox_env(tmp_path: Path):
    """Create isolated filesystem sandbox directories and test settings."""
    allowed_rec_root = tmp_path / "allowed_rec"
    allowed_exp_root = tmp_path / "allowed_exp"
    outside_root = tmp_path / "outside"

    rec_dir = allowed_rec_root / "recordings"
    exp_dir = allowed_exp_root / "exports"

    (rec_dir / "streamer_a").mkdir(parents=True)
    (rec_dir / "streamer_b" / "nested").mkdir(parents=True)
    (exp_dir / "20261128_120000").mkdir(parents=True)
    outside_root.mkdir(parents=True)

    # Create mock media files covering all 7 supported extensions + ignored non-video
    for name in (
        "alpha.mp4",
        "bravo.flv",
        "charlie.mkv",
        "delta.mov",
        "echo.avi",
        "foxtrot.ts",
        "golf.webm",
        "notes.txt",
    ):
        (rec_dir / name).write_bytes(b"mock-media-content-" + name.encode("utf-8"))

    (rec_dir / "streamer_a" / "song_session.flv").write_bytes(b"x" * 4096)
    (rec_dir / "streamer_b" / "nested" / "deep.mp4").write_bytes(b"y" * 2048)
    (exp_dir / "20261128_120000" / "01_test.mp4").write_bytes(b"exported-clip")
    (outside_root / "secret_host_file.txt").write_text("TOP_SECRET", encoding="utf-8")

    db_path = tmp_path / "test.db"
    settings = Settings(
        database_url=f"sqlite:///{db_path}",
        redis_url="redis://127.0.0.1:6399/15",
        secret_key="test-secret-key-at-least-32-bytes-long",
        admin_username="admin",
        admin_password="admin-password",
        allowed_recording_roots=str(allowed_rec_root),
        allowed_export_roots=str(allowed_exp_root),
        default_recording_dir=str(rec_dir),
        default_export_dir=str(exp_dir),
        app_cache_dir=str(tmp_path / "cache"),
        model_cache_dir=str(tmp_path / "models"),
    )

    return {
        "tmp_path": tmp_path,
        "allowed_rec_root": allowed_rec_root,
        "allowed_exp_root": allowed_exp_root,
        "outside_root": outside_root,
        "rec_dir": rec_dir,
        "exp_dir": exp_dir,
        "settings": settings,
    }


@pytest.fixture()
def make_symlink():
    def create(link: Path, target: Path, *, directory: bool = False) -> None:
        try:
            link.symlink_to(target, target_is_directory=directory)
        except OSError as exc:
            if getattr(exc, "winerror", None) == 1314:
                pytest.skip("Windows 当前会话缺少创建符号链接的权限")
            raise

    return create


@pytest.fixture()
def escape_links(sandbox_env, make_symlink):
    rec_dir = sandbox_env["rec_dir"]
    outside_root = sandbox_env["outside_root"]
    make_symlink(rec_dir / "escape_file.mp4", outside_root / "secret_host_file.txt")
    make_symlink(rec_dir / "escape_dir", outside_root, directory=True)
    return ("escape_file.mp4", "escape_dir")


@pytest.fixture()
def test_db_factory(sandbox_env):
    settings: Settings = sandbox_env["settings"]
    engine = create_db_engine(settings.database_url)
    Base.metadata.create_all(bind=engine)
    factory = sessionmaker(bind=engine, autocommit=False, autoflush=False, expire_on_commit=False)

    with factory() as session:
        admin = User(
            username=settings.admin_username,
            password_hash=hash_password(settings.admin_password),
            role=UserRole.ADMIN.value,
            is_active=True,
        )
        operator = User(
            username="operator",
            password_hash=hash_password("operator-password"),
            role=UserRole.USER.value,
            is_active=True,
        )
        session.add_all([admin, operator])
        session.commit()
        ensure_default_settings(session, settings)

    yield factory
    engine.dispose()


@pytest.fixture()
def client(sandbox_env, test_db_factory: sessionmaker[Session]):
    settings: Settings = sandbox_env["settings"]
    app = create_app()

    def _override_db():
        db = test_db_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings

    with TestClient(app) as c:
        yield c


@pytest.fixture()
def admin_client(sandbox_env, test_db_factory):
    settings: Settings = sandbox_env["settings"]
    app = create_app()

    def _override_db():
        db = test_db_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings

    with TestClient(app) as c:
        res = c.post(
            "/api/auth/login",
            json={"username": "admin", "password": "admin-password"},
        )
        assert res.status_code == 200
        yield c


@pytest.fixture()
def user_client(sandbox_env, test_db_factory):
    settings: Settings = sandbox_env["settings"]
    app = create_app()

    def _override_db():
        db = test_db_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: settings

    with TestClient(app) as c:
        res = c.post(
            "/api/auth/login",
            json={"username": "operator", "password": "operator-password"},
        )
        assert res.status_code == 200
        yield c
