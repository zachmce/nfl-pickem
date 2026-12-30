"""Demo-only: position the 2025 playoffs and give every demo bot a bracket."""

from __future__ import annotations

import random
from datetime import datetime

from sqlmodel import Session, col, delete, select

from app.models import PostseasonEntry, PostseasonGame, PostseasonStanding, Team, User
from app.scoreboard.demo import Demo2025Source, load_postseason_fixture
from app.seeds.bots import BOT_ACCOUNTS
from app.services.postseason import refresh_postseason
from app.services.postseason_bracket import CONFERENCES, ROUNDS, build_bracket


def _bot_picks(
    rng: random.Random, seeds: dict[str, list[int | None]], winners: dict[int, set[int]]
) -> dict[str, list[int]]:
    """Fill a bracket round by round, right a bit more often than not."""
    picks: dict[int, list[int]] = {r: [] for r in ROUNDS}
    for round_ in ROUNDS:
        for game in build_bracket(seeds, picks):
            if game.round != round_ or game.home is None or game.away is None:
                continue
            right = next((t for t in (game.home, game.away) if t in winners[round_]), None)
            guess = rng.choice((game.home, game.away))
            picks[round_].append(right if right is not None and rng.random() < 0.45 else guess)
    return {str(r): teams for r, teams in picks.items()}


def seed_postseason_demo(session: Session, source: Demo2025Source, *, now: datetime) -> None:
    """Rebuild playoff games, standings and bot brackets (caller commits)."""
    session.exec(delete(PostseasonGame))
    session.exec(delete(PostseasonStanding))
    refresh_postseason(session, source, now=now)

    fixture = load_postseason_fixture()
    ids = {t.abbreviation: t.id for t in session.exec(select(Team)).all() if t.id is not None}
    winners: dict[int, set[int]] = {r: set() for r in ROUNDS}
    for game in fixture["games"]:
        best = max(game["home"], game["away"], key=lambda side: side["score"])
        winners[game["round"]].add(ids[best["abbreviation"]])
    official: dict[str, list[int | None]] = {
        c: [ids[a] for a in fixture["seeds"][c][:7]] for c in CONFERENCES
    }
    names = [name for name, _, _ in BOT_ACCOUNTS]
    for bot in session.exec(select(User).where(col(User.display_name).in_(names))).all():
        rng = random.Random(bot.display_name)
        seeds = {c: list(order) for c, order in official.items()}
        for order in seeds.values():
            i, j = rng.choice([0, 1, 2]), rng.choice([4, 5])
            order[i], order[i + 1] = order[i + 1], order[i]
            order[j], order[j + 1] = order[j + 1], order[j]
        entry = session.exec(
            select(PostseasonEntry).where(
                PostseasonEntry.user_id == bot.id, PostseasonEntry.season == fixture["season"]
            )
        ).first() or PostseasonEntry(user_id=bot.id or 0, season=fixture["season"])
        entry.seeds = seeds
        entry.picks = _bot_picks(rng, official, winners)
        session.add(entry)
