"""Initial 10-table schema for bililive-singing-clipper.

Revision ID: 0001_initial_schema
Revises:
Create Date: 2026-11-28
"""
from collections.abc import Sequence

from alembic import op

from app.db.models import Base

revision: str = "0001_initial_schema"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    Base.metadata.create_all(bind=bind)


def downgrade() -> None:
    bind = op.get_bind()
    Base.metadata.drop_all(bind=bind)
