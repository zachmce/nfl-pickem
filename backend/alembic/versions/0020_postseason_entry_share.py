"""postseason_entry.shared_bracket / shared_at — a bracket shown off before the lock

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-30 00:00:00.000000

Both nullable with no backfill: NULL means the player has not used their post yet.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("postseason_entry", sa.Column("shared_bracket", sa.JSON(), nullable=True))
    op.add_column(
        "postseason_entry", sa.Column("shared_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("postseason_entry", "shared_at")
    op.drop_column("postseason_entry", "shared_bracket")
