"""Postseason bracket: polling, reads, saving a bracket and the leaderboard.

The rules live in :mod:`app.services.postseason_bracket`; this module loads and stores
rows around them. Two moments matter:

* **Field set** - the regular season is over and the real seeds are known. Every
  bracket is evaluated on the real seeds from then on; a player's own seeds are kept
  untouched as their prediction.
* **Lock** - the first Wild Card kickoff. Nothing can be edited after it, and only then
  may anyone read another player's bracket.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import structlog
from sqlmodel import Session, col, select

from app.exceptions import ConflictError, NotFoundError, ValidationError
from app.models import (
    GameStatus,
    PostseasonEntry,
    PostseasonGame,
    PostseasonStanding,
    Team,
    User,
)
from app.scoreboard.port import PostseasonSource, ScoreboardFetchError
from app.scoreboard.types import PostseasonScoreboardGame
from app.services.postseason_bracket import (
    CONFERENCES,
    DIVISION_WINNERS,
    DIVISIONS,
    GAMES_PER_ROUND,
    ROUNDS,
    SEEDS_PER_CONFERENCE,
    WILD_CARD,
    ActualGame,
    BracketGame,
    BracketScore,
    build_bracket,
    prune_picks,
    score_bracket,
)
from app.services.standings import active_season

logger = structlog.get_logger(__name__)

REGULAR_SEASON_GAMES = 17


def as_aware(dt: datetime | None) -> datetime | None:
    """Re-attach UTC to a datetime SQLite read back naive."""
    return dt.replace(tzinfo=UTC) if dt is not None and dt.tzinfo is None else dt


@dataclass(frozen=True)
class PostseasonState:
    """Everything shared by all players for one season."""

    season: int
    teams: dict[int, Team]
    standings: list[PostseasonStanding]
    games: list[PostseasonGame]
    official_seeds: dict[str, list[int | None]] | None
    locks_at: datetime | None
    lock_time_known: bool
    locked: bool

    @property
    def actual(self) -> list[ActualGame]:
        return [ActualGame(g.round, g.home_team_id, g.away_team_id, _winner(g)) for g in self.games]


def _winner(game: PostseasonGame) -> int | None:
    if game.status is not GameStatus.FINAL or game.home_score is None or game.away_score is None:
        return None
    if game.home_score == game.away_score:
        return None  # playoff games cannot tie; treat bad data as undecided
    return game.home_team_id if game.home_score > game.away_score else game.away_team_id


def _official_seeds(
    teams: dict[int, Team], standings: Sequence[PostseasonStanding], games: Sequence[PostseasonGame]
) -> dict[str, list[int | None]] | None:
    """The real seeds once the regular season is over, else None.

    Over means every team has a full record, or ESPN already names every Wild Card
    team (covers a cancelled regular-season game).
    """
    wild = [g for g in games if g.round == WILD_CARD]
    drawn = len(wild) == GAMES_PER_ROUND[WILD_CARD] and all(
        g.home_team_id is not None and g.away_team_id is not None for g in wild
    )
    finished = len(standings) == len(DIVISIONS) and all(
        s.wins + s.losses + s.ties >= REGULAR_SEASON_GAMES for s in standings
    )
    if not standings or not (drawn or finished):
        return None
    seeds: dict[str, list[int | None]] = {}
    for conference in CONFERENCES:
        rows = sorted(
            (
                s
                for s in standings
                if s.seed <= SEEDS_PER_CONFERENCE
                and DIVISIONS[teams[s.team_id].abbreviation][0] == conference
            ),
            key=lambda s: s.seed,
        )
        winners = {DIVISIONS[teams[s.team_id].abbreviation][1] for s in rows[:DIVISION_WINNERS]}
        if [s.seed for s in rows] != list(range(1, 8)) or len(winners) != DIVISION_WINNERS:
            logger.warning("postseason_seeds_invalid", conference=conference)
            return None
        seeds[conference] = [s.team_id for s in rows]
    if drawn:
        expected = {(g.home, g.away) for g in build_bracket(seeds, {}) if g.round == WILD_CARD}
        if expected != {(g.home_team_id, g.away_team_id) for g in wild}:
            logger.warning("postseason_seeds_do_not_match_wild_card_games")
    return seeds


def load_state(session: Session, *, now: datetime | None = None) -> PostseasonState | None:
    """Load the active season's shared state, or None before any season exists."""
    now = now or datetime.now(UTC)
    season = active_season(session)
    if season is None:
        return None
    teams = {
        t.id: t
        for t in session.exec(select(Team)).all()
        if t.id is not None and t.abbreviation in DIVISIONS
    }
    standings = list(
        session.exec(select(PostseasonStanding).where(PostseasonStanding.season == season)).all()
    )
    games = sorted(
        session.exec(select(PostseasonGame).where(PostseasonGame.season == season)).all(),
        key=lambda g: (g.round, as_aware(g.kickoff_at) or datetime.max.replace(tzinfo=UTC), g.id),
    )
    wild = [g for g in games if g.round == WILD_CARD]
    first = min(
        (g for g in wild if g.kickoff_at is not None),
        key=lambda g: as_aware(g.kickoff_at) or now,
        default=None,
    )
    locks_at = as_aware(first.kickoff_at) if first else None
    return PostseasonState(
        season=season,
        teams=teams,
        standings=standings,
        games=games,
        official_seeds=_official_seeds(teams, standings, games),
        locks_at=locks_at,
        lock_time_known=first is not None and first.kickoff_time_known,
        locked=(locks_at is not None and now >= locks_at)
        or any(g.status is not GameStatus.SCHEDULED for g in wild),
    )


# ---------------------------------------------------------------------------
# Polling
# ---------------------------------------------------------------------------


def _store_round(
    session: Session, season: int, round_: int, fetched: Sequence[PostseasonScoreboardGame]
) -> None:
    team_ids = {str(t.espn_team_id): t.id for t in session.exec(select(Team)).all()}
    rows = {
        g.espn_event_id: g
        for g in session.exec(
            select(PostseasonGame).where(
                PostseasonGame.season == season, PostseasonGame.round == round_
            )
        ).all()
    }
    seen: set[int] = set()
    for item in fetched:
        src = item.game
        if src.espn_event_id is None:
            continue
        event_id = int(src.espn_event_id)
        seen.add(event_id)
        row = rows.get(event_id) or PostseasonGame(
            season=season, round=round_, espn_event_id=event_id
        )
        row.home_team_id = team_ids.get(src.home.espn_team_id or "")
        row.away_team_id = team_ids.get(src.away.espn_team_id or "")
        row.kickoff_at = src.kickoff_at or row.kickoff_at
        row.kickoff_time_known = item.time_known
        row.status = src.status
        if src.status is GameStatus.SCHEDULED:
            row.home_score = row.away_score = None
        else:
            row.home_score = src.home.score if src.home.score is not None else row.home_score
            row.away_score = src.away.score if src.away.score is not None else row.away_score
        session.add(row)
    # ESPN may replace its placeholder events once the matchups are known.
    for event_id, row in rows.items():
        if seen and event_id not in seen and row.status is GameStatus.SCHEDULED:
            session.delete(row)


def _store_standings(session: Session, source: PostseasonSource, season: int) -> None:
    team_ids = {str(t.espn_team_id): t.id for t in session.exec(select(Team)).all()}
    rows = {
        s.team_id: s
        for s in session.exec(
            select(PostseasonStanding).where(PostseasonStanding.season == season)
        ).all()
    }
    for item in source.fetch_standings(season):
        team_id = team_ids.get(item.espn_team_id)
        if team_id is None:
            continue
        row = rows.get(team_id) or PostseasonStanding(
            season=season, team_id=team_id, seed=item.seed
        )
        row.wins, row.losses, row.ties, row.seed = item.wins, item.losses, item.ties, item.seed
        row.eliminated = item.eliminated
        row.clinched_division = item.clinched_division
        session.add(row)


def refresh_postseason(
    session: Session, source: PostseasonSource, *, now: datetime | None = None
) -> dict[str, int]:
    """Poll the playoffs once; the caller commits.

    Only the round being played and the next one are polled (later rounds just once, for
    their dates),
    and the standings stop moving when the brackets lock.
    """
    now = now or datetime.now(UTC)
    season = active_season(session)
    if season is None:
        return {"rounds": 0, "failed": 0}
    rounds = failed = 0
    open_rounds = 0
    for round_ in ROUNDS:
        rows = session.exec(
            select(PostseasonGame).where(
                PostseasonGame.season == season, PostseasonGame.round == round_
            )
        ).all()
        if len(rows) >= GAMES_PER_ROUND[round_] and (
            all(g.status is GameStatus.FINAL for g in rows) or open_rounds >= 2
        ):
            continue
        open_rounds += 1
        try:
            _store_round(session, season, round_, source.fetch_postseason_round(season, round_))
            rounds += 1
        except ScoreboardFetchError as exc:
            failed += 1
            logger.warning("postseason_round_fetch_failed", round=round_, error=str(exc))
    session.flush()
    state = load_state(session, now=now)
    if state is not None and not (state.locked and state.official_seeds):
        try:
            _store_standings(session, source, season)
        except ScoreboardFetchError as exc:
            failed += 1
            logger.warning("postseason_standings_fetch_failed", error=str(exc))
    return {"rounds": rounds, "failed": failed}


# ---------------------------------------------------------------------------
# Player brackets
# ---------------------------------------------------------------------------


def get_entry(session: Session, *, user_id: int, season: int) -> PostseasonEntry | None:
    return session.exec(
        select(PostseasonEntry).where(
            PostseasonEntry.user_id == user_id, PostseasonEntry.season == season
        )
    ).first()


def _picks_by_round(entry: PostseasonEntry) -> dict[int, list[int]]:
    return {r: list(entry.picks.get(str(r), [])) for r in ROUNDS}


def entry_bracket(state: PostseasonState, entry: PostseasonEntry) -> list[BracketGame]:
    return build_bracket(state.official_seeds or entry.seeds, _picks_by_round(entry))


def _check_seeds(state: PostseasonState, seeds: dict[str, list[int | None]]) -> None:
    def fail(message: str) -> None:
        raise ValidationError(message, reason="invalid_seeds")

    if set(seeds) != set(CONFERENCES):
        fail("Seeds need an AFC and an NFC list")
    for conference, order in seeds.items():
        if len(order) != SEEDS_PER_CONFERENCE:
            fail(f"{conference} needs exactly seven seeds")
        chosen = [t for t in order if t is not None]
        if len(set(chosen)) != len(chosen):
            fail("A team can only have one seed")
        if any(
            t not in state.teams or DIVISIONS[state.teams[t].abbreviation][0] != conference
            for t in chosen
        ):
            fail(f"Every {conference} seed must be an {conference} team")
        winners = [
            DIVISIONS[state.teams[t].abbreviation][1]
            for t in order[:DIVISION_WINNERS]
            if t is not None
        ]
        if len(set(winners)) != len(winners):
            fail("Seeds 1 to 4 are division winners: one team per division")


def save_entry(
    session: Session,
    *,
    user_id: int,
    seeds: dict[str, list[int | None]] | None,
    picks: dict[int, list[int]],
    now: datetime | None = None,
) -> tuple[PostseasonState, PostseasonEntry]:
    """Replace the player's bracket. Raises a typed 4xx error when it may not change."""
    state = load_state(session, now=now)
    if state is None:
        raise NotFoundError("No season has been loaded yet", reason="no_season")
    if state.locked:
        raise ConflictError("Brackets are locked", reason="bracket_locked")
    if seeds is not None and state.official_seeds is not None:
        raise ConflictError("The playoff field is set, reload the page", reason="field_set")
    if any(t not in state.teams for teams in picks.values() for t in teams):
        raise ValidationError("Unknown team in picks", reason="invalid_picks")
    if seeds is not None:
        _check_seeds(state, seeds)
    entry = get_entry(session, user_id=user_id, season=state.season) or PostseasonEntry(
        user_id=user_id, season=state.season, seeds={c: [None] * 7 for c in CONFERENCES}
    )
    if seeds is not None:
        entry.seeds = seeds
    kept = prune_picks(state.official_seeds or entry.seeds, picks)
    entry.picks = {str(r): teams for r, teams in kept.items()}
    entry.updated_at = now or datetime.now(UTC)
    session.add(entry)
    return state, entry


def share_entry(session: Session, *, user_id: int, now: datetime | None = None) -> PostseasonEntry:
    """Queue the player's complete bracket for Discord, once (caller commits).

    A copy is queued, so changes made after the click are not what gets posted.
    """
    state = load_state(session, now=now)
    if state is None:
        raise NotFoundError("No season has been loaded yet", reason="no_season")
    if state.locked:
        raise ConflictError("Brackets are locked", reason="bracket_locked")
    entry = get_entry(session, user_id=user_id, season=state.season)
    if entry is None or any(g.winner is None for g in entry_bracket(state, entry)):
        raise ConflictError("Pick all 13 games first", reason="bracket_incomplete")
    if entry.shared_bracket is not None:
        raise ConflictError("You already posted your bracket", reason="already_shared")
    entry.shared_bracket = {
        "seeds": state.official_seeds or entry.seeds,
        "picks": dict(entry.picks),
    }
    entry.shared_at = None
    session.add(entry)
    return entry


def reset_share(session: Session, *, user_id: int) -> None:
    """Let the player post again this season (caller commits)."""
    season = active_season(session)
    entry = None if season is None else get_entry(session, user_id=user_id, season=season)
    if entry is not None:
        entry.shared_bracket = entry.shared_at = None
        session.add(entry)


def shared_user_ids(session: Session) -> set[int]:
    """The players who used their post this season."""
    season = active_season(session)
    if season is None:
        return set()
    return set(
        session.exec(
            select(PostseasonEntry.user_id).where(
                PostseasonEntry.season == season, col(PostseasonEntry.shared_bracket).is_not(None)
            )
        ).all()
    )


@dataclass(frozen=True)
class LeaderboardRow:
    user: User
    rank: int
    score: BracketScore
    games: list[BracketGame]
    entry: PostseasonEntry


def leaderboard(session: Session, state: PostseasonState) -> list[LeaderboardRow]:
    """Every active player with at least one pick, best first, ties sharing a rank."""
    found = session.exec(
        select(PostseasonEntry, User)
        .join(User, col(User.id) == col(PostseasonEntry.user_id))
        .where(PostseasonEntry.season == state.season, col(User.is_active).is_(True))
    ).all()
    actual = state.actual
    scored = []
    for entry, user in found:
        games = entry_bracket(state, entry)
        if any(g.winner is not None for g in games):
            scored.append((user, score_bracket(games, actual), games, entry))
    scored.sort(key=lambda r: (-r[1].total, r[0].display_name.lower()))
    totals = [r[1].total for r in scored]
    return [
        LeaderboardRow(user, totals.index(score.total) + 1, score, games, entry)
        for user, score, games, entry in scored
    ]


# ---------------------------------------------------------------------------
# Bracket images: brackets to post to Discord or download
# ---------------------------------------------------------------------------

# Lets a save that was accepted just before the lock finish before anything is posted.
POST_DELAY = timedelta(minutes=1)


@dataclass(frozen=True)
class CardTeam:
    abbreviation: str
    display_name: str
    seed: int

    @property
    def nickname(self) -> str:
        return self.display_name.split(" ")[-1]


@dataclass(frozen=True)
class CardGame:
    round: int
    conference: str | None
    home: CardTeam | None
    away: CardTeam | None
    winner: CardTeam | None


@dataclass(frozen=True)
class BracketCard:
    """One player's bracket as plain data, safe to use outside the session."""

    entry_id: int
    season: int
    display_name: str
    games: tuple[CardGame, ...]


@dataclass(frozen=True)
class UnpostedBrackets:
    cards: tuple[BracketCard, ...]
    # True while no bracket of the season is out yet: the announcement goes first.
    first: bool


def _card(
    state: PostseasonState,
    entry: PostseasonEntry,
    user: User,
    seeds: dict[str, list[int | None]],
    games: Sequence[BracketGame],
) -> BracketCard:
    def team(team_id: int | None) -> CardTeam | None:
        if team_id is None:
            return None
        order = next(o for o in seeds.values() if team_id in o)
        found = state.teams[team_id]
        return CardTeam(found.abbreviation, found.display_name, order.index(team_id) + 1)

    return BracketCard(
        entry_id=entry.id or 0,
        season=state.season,
        display_name=user.display_name,
        games=tuple(
            CardGame(g.round, g.conference, team(g.home), team(g.away), team(g.winner))
            for g in games
        ),
    )


def own_card(session: Session, user: User, *, now: datetime | None = None) -> BracketCard:
    """The player's own bracket as it is now, for the image they can download.

    It has to be complete while it can still be edited; after the lock it is final as is.
    """
    state = load_state(session, now=now)
    if state is None or user.id is None:
        raise NotFoundError("No season has been loaded yet", reason="no_season")
    entry = get_entry(session, user_id=user.id, season=state.season)
    picked = [] if entry is None else [g.winner is not None for g in entry_bracket(state, entry)]
    if entry is None or not any(picked):
        raise ConflictError("You have no bracket yet", reason="no_bracket")
    if not state.locked and not all(picked):
        raise ConflictError("Pick all 13 games first", reason="bracket_incomplete")
    seeds = state.official_seeds or entry.seeds
    return _card(state, entry, user, seeds, entry_bracket(state, entry))


def unposted_shares(session: Session, *, now: datetime | None = None) -> tuple[BracketCard, ...]:
    """The brackets players asked to post, as they were at the click.

    Empty after the lock: everyone's final bracket is posted then.
    """
    found = session.exec(
        select(PostseasonEntry, User)
        .join(User, col(User.id) == col(PostseasonEntry.user_id))
        .where(
            col(PostseasonEntry.shared_bracket).is_not(None),
            col(PostseasonEntry.shared_at).is_(None),
            col(User.is_active).is_(True),
        )
        .order_by(col(PostseasonEntry.id))
    ).all()
    state = load_state(session, now=now) if found else None
    if state is None or state.locked:
        return ()
    cards = []
    for entry, user in found:
        shared = entry.shared_bracket
        if shared is None or entry.season != state.season:
            continue
        picks = {int(r): teams for r, teams in shared["picks"].items()}
        cards.append(
            _card(state, entry, user, shared["seeds"], build_bracket(shared["seeds"], picks))
        )
    return tuple(cards)


def mark_bracket_shared(session: Session, entry_id: int, *, now: datetime | None = None) -> None:
    """Record that Discord accepted this player's early post (caller commits)."""
    entry = session.get(PostseasonEntry, entry_id)
    if entry is not None and entry.shared_bracket is not None:
        entry.shared_at = now or datetime.now(UTC)
        session.add(entry)


def unposted_brackets(session: Session, *, now: datetime | None = None) -> UnpostedBrackets:
    """The locked brackets Discord has not received yet; empty before the lock.

    A lock whose kickoff time is still a placeholder does not count: that time can move,
    and a posted bracket cannot be taken back.
    """
    now = now or datetime.now(UTC)
    nothing = UnpostedBrackets((), first=False)
    state = load_state(session, now=now)
    if state is None or not state.locked or state.official_seeds is None:
        return nothing
    started = any(g.status is not GameStatus.SCHEDULED for g in state.games if g.round == WILD_CARD)
    due = (
        state.lock_time_known and state.locks_at is not None and now >= state.locks_at + POST_DELAY
    )
    if not (started or due):
        return nothing
    seeds = state.official_seeds
    rows = leaderboard(session, state)
    waiting = sorted(
        (r for r in rows if r.entry.posted_at is None), key=lambda r: r.user.display_name.lower()
    )
    return UnpostedBrackets(
        tuple(_card(state, r.entry, r.user, seeds, r.games) for r in waiting),
        first=len(waiting) == len(rows),
    )


def mark_brackets_posted(
    session: Session, entry_ids: Sequence[int], *, now: datetime | None = None
) -> None:
    """Record that Discord accepted these brackets (caller commits)."""
    for entry in session.exec(
        select(PostseasonEntry).where(col(PostseasonEntry.id).in_(entry_ids))
    ).all():
        entry.posted_at = now or datetime.now(UTC)
        session.add(entry)
