"""postseason — playoff games, standings and player brackets

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-29 00:00:00.000000

Three new, empty tables; nothing existing changes. ``postseason_game.status`` reuses
the existing ``gamestatus`` enum (``create_type=False``), so the downgrade must not
drop the type.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "postseason_game",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("season", sa.Integer(), nullable=False),
        sa.Column("round", sa.Integer(), nullable=False),
        sa.Column("espn_event_id", sa.Integer(), nullable=False),
        sa.Column("home_team_id", sa.Integer(), nullable=True),
        sa.Column("away_team_id", sa.Integer(), nullable=True),
        sa.Column("kickoff_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("kickoff_time_known", sa.Boolean(), nullable=False),
        sa.Column(
            "status",
            postgresql.ENUM(
                "SCHEDULED", "IN_PROGRESS", "FINAL", name="gamestatus", create_type=False
            ),
            nullable=False,
        ),
        sa.Column("home_score", sa.Integer(), nullable=True),
        sa.Column("away_score", sa.Integer(), nullable=True),
        sa.ForeignKeyConstraint(["home_team_id"], ["team.id"]),
        sa.ForeignKeyConstraint(["away_team_id"], ["team.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("espn_event_id"),
    )
    op.create_index("ix_postseason_game_season", "postseason_game", ["season"])
    op.create_table(
        "postseason_standing",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("season", sa.Integer(), nullable=False),
        sa.Column("team_id", sa.Integer(), nullable=False),
        sa.Column("wins", sa.Integer(), nullable=False),
        sa.Column("losses", sa.Integer(), nullable=False),
        sa.Column("ties", sa.Integer(), nullable=False),
        sa.Column("seed", sa.Integer(), nullable=False),
        sa.Column("eliminated", sa.Boolean(), nullable=False),
        sa.Column("clinched_division", sa.Boolean(), nullable=False),
        sa.ForeignKeyConstraint(["team_id"], ["team.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("season", "team_id", name="uq_postseason_standing_season_team"),
    )
    op.create_table(
        "postseason_entry",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("season", sa.Integer(), nullable=False),
        sa.Column("seeds", sa.JSON(), nullable=False),
        sa.Column("picks", sa.JSON(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "season", name="uq_postseason_entry_user_season"),
    )


def downgrade() -> None:
    op.drop_table("postseason_entry")
    op.drop_table("postseason_standing")
    op.drop_index("ix_postseason_game_season", table_name="postseason_game")
    op.drop_table("postseason_game")
