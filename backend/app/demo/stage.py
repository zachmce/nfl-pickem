"""Jump the demo season to a named moment, so each postseason state can be tried.

The demo season is positioned by one persisted anchor (:mod:`app.demo.anchor`). A stage
is a moment on the real 2025 calendar; jumping there means storing the anchor that makes
that moment "now" and reseeding. Players' own postseason brackets survive a jump, so one
bracket can be followed from the first pick to the final score.

CLI (demo only)::

    python -m app.demo.stage field_set
"""

from __future__ import annotations

import sys
from datetime import UTC, datetime

from sqlmodel import Session

from app.demo.anchor import DEMO_KICKOFF_BUFFER, store_demo_anchor
from app.demo.offset import load_fixture_kickoffs

STAGES: dict[str, tuple[str, datetime]] = {
    "season_start": ("Week 1", datetime(2025, 9, 4, 0, 20, tzinfo=UTC)),
    "week_18": ("Before Week 18", datetime(2026, 1, 2, 18, 0, tzinfo=UTC)),
    "field_set": ("Field set", datetime(2026, 1, 8, 18, 0, tzinfo=UTC)),
    "wild_card": ("Wild Card weekend", datetime(2026, 1, 12, 12, 0, tzinfo=UTC)),
    "divisional_done": ("After Divisional", datetime(2026, 1, 20, 12, 0, tzinfo=UTC)),
    "super_bowl": ("Before the Super Bowl", datetime(2026, 2, 2, 12, 0, tzinfo=UTC)),
    "finished": ("Finished", datetime(2026, 2, 10, 12, 0, tzinfo=UTC)),
}


def stage_anchor(stage: str, now: datetime) -> datetime:
    """The anchor that puts ``stage`` at ``now`` (inverse of ``offset_from_anchor``)."""
    return min(load_fixture_kickoffs()[1]) + (now - STAGES[stage][1]) - DEMO_KICKOFF_BUFFER


def jump_to_stage(session: Session, stage: str, *, now: datetime | None = None) -> None:
    """Reposition and reseed the demo season at ``stage`` (commits)."""
    from app.seeds.demo import seed_demo

    if stage not in STAGES:
        raise ValueError(f"unknown stage {stage!r}; choose from {', '.join(STAGES)}")
    now = now or datetime.now(UTC)
    store_demo_anchor(session, stage_anchor(stage, now))
    session.flush()
    seed_demo(session, now=now)


def main() -> None:
    from app.config import settings
    from app.db import task_session

    if not settings.is_demo_data:
        raise SystemExit("IS_DEMO_DATA is off: refusing to move the season.")
    if len(sys.argv) != 2 or sys.argv[1] not in STAGES:
        raise SystemExit(f"usage: python -m app.demo.stage [{'|'.join(STAGES)}]")
    with task_session() as session:
        jump_to_stage(session, sys.argv[1])
    print(f"Demo season is now at: {STAGES[sys.argv[1]][0]}")


if __name__ == "__main__":
    main()
