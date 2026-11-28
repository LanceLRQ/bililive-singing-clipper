from pathlib import Path

from alembic.config import Config
from sqlalchemy import inspect, select

from alembic import command
from app.config import get_settings
from app.db import session as db_session
from app.db.models import SystemSetting, User
from app.main import initialize_app_state


def test_alembic_upgrade_creates_all_ten_tables_and_bootstraps_state(
    tmp_path: Path, monkeypatch
):
    db_file = tmp_path / "alembic_test.db"
    db_url = f"sqlite:///{db_file}"

    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setenv("ADMIN_USERNAME", "boot_admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "boot-secret-pass")
    get_settings.cache_clear()
    db_session._engine = None
    db_session._session_factory = None

    try:
        alembic_ini = Path(__file__).resolve().parents[1] / "alembic.ini"
        cfg = Config(str(alembic_ini))
        cfg.set_main_option("sqlalchemy.url", db_url)
        command.upgrade(cfg, "head")

        engine = db_session.get_engine()
        tables = set(inspect(engine).get_table_names())
        expected_tables = {
            "users",
            "system_settings",
            "source_files",
            "projects",
            "analysis_runs",
            "detection_segments",
            "edit_segments",
            "export_jobs",
            "export_files",
            "task_logs",
        }
        assert expected_tables.issubset(tables)

        initialize_app_state()
        with db_session.get_session_factory()() as s:
            admin = s.scalar(select(User).where(User.username == "boot_admin"))
            assert admin is not None
            assert admin.role == "admin"
            setting = s.get(SystemSetting, "app_settings")
            assert setting is not None
    finally:
        if db_session._engine is not None:
            db_session._engine.dispose()
        db_session._engine = None
        db_session._session_factory = None
        get_settings.cache_clear()
