"""postseason_entry.posted_at — which brackets the bot has posted to Discord

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-30 00:00:00.000000

Nullable with no backfill: NULL means "not posted yet", which is right for every
existing row because nothing is posted before the first Wild Card kickoff.
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "postseason_entry", sa.Column("posted_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("postseason_entry", "posted_at")
