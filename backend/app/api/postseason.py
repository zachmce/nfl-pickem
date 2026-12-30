"""Authenticated postseason bracket endpoints.

The acting user always comes from the session, never the request, so a player can only
read or change their own bracket. Other players' brackets are served by the leaderboard
and only after the lock (same rule as the weekly picks). A player may show their own
bracket earlier by posting it to Discord.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response
from sqlmodel import Session

from app.api.deps import get_current_user
from app.bot.bracket_image import render_bracket
from app.db import commit_or_conflict, get_session
from app.exceptions import NotFoundError
from app.models import PostseasonEntry, User
from app.schemas.postseason import (
    PostseasonBracketGame,
    PostseasonEntryWrite,
    PostseasonGameRead,
    PostseasonLeaderboard,
    PostseasonLeaderboardRow,
    PostseasonRead,
    PostseasonTeam,
)
from app.services import postseason as service
from app.services.postseason_bracket import (
    CONFERENCES,
    DIVISIONS,
    ROUNDS,
    SEEDS_PER_CONFERENCE,
    pick_points,
    pick_value,
)

router = APIRouter(prefix="/api/postseason", tags=["postseason"])


def _require_state(session: Session) -> service.PostseasonState:
    state = service.load_state(session)
    if state is None:
        raise NotFoundError("No season has been loaded yet", reason="no_season")
    return state


def _read(state: service.PostseasonState, entry: PostseasonEntry | None) -> PostseasonRead:
    teams = []
    for row in sorted(state.standings, key=lambda s: s.seed):
        team = state.teams[row.team_id]
        conference, division = DIVISIONS[team.abbreviation]
        teams.append(
            PostseasonTeam(
                id=row.team_id,
                abbreviation=team.abbreviation,
                display_name=team.display_name,
                conference=conference,
                division=division,
                wins=row.wins,
                losses=row.losses,
                ties=row.ties,
                seed=row.seed,
                eliminated=row.eliminated,
                clinched_division=row.clinched_division,
            )
        )
    games = [
        PostseasonGameRead(
            round=g.round,
            home_team_id=g.home_team_id,
            away_team_id=g.away_team_id,
            kickoff_at=service.as_aware(g.kickoff_at),
            kickoff_time_known=g.kickoff_time_known,
            status=g.status,
            home_score=g.home_score,
            away_score=g.away_score,
            winner_team_id=actual.winner,
        )
        for g, actual in zip(state.games, state.actual, strict=True)
    ]
    return PostseasonRead(
        season=state.season,
        locks_at=state.locks_at,
        lock_time_known=state.lock_time_known,
        locked=state.locked,
        official_seeds=state.official_seeds,
        teams=teams,
        games=games,
        my_seeds=entry.seeds if entry else {c: [None] * SEEDS_PER_CONFERENCE for c in CONFERENCES},
        my_picks=entry.picks if entry else {str(r): [] for r in ROUNDS},
        my_share="available"
        if entry is None or entry.shared_bracket is None
        else "queued"
        if entry.shared_at is None
        else "posted",
    )


@router.get("", response_model=PostseasonRead)
def read(
    user: User = Depends(get_current_user), session: Session = Depends(get_session)
) -> PostseasonRead:
    """The playoff picture and the caller's own bracket."""
    assert user.id is not None
    state = _require_state(session)
    return _read(state, service.get_entry(session, user_id=user.id, season=state.season))


@router.put("/entry", response_model=PostseasonRead)
def save(
    payload: PostseasonEntryWrite,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_session),
) -> PostseasonRead:
    """Replace the caller's bracket (409 once locked)."""
    assert user.id is not None
    state, entry = service.save_entry(
        session,
        user_id=user.id,
        seeds={c: list(s) for c, s in payload.seeds.items()} if payload.seeds else None,
        picks={int(r): teams for r, teams in payload.picks.items()},
    )
    commit_or_conflict(session, reason="concurrent_bracket_conflict")
    session.refresh(entry)
    return _read(state, entry)


@router.post("/entry/share", status_code=204)
def share(user: User = Depends(get_current_user), session: Session = Depends(get_session)) -> None:
    """Queue the caller's complete bracket for Discord (409 when locked or already used)."""
    assert user.id is not None
    service.share_entry(session, user_id=user.id)
    commit_or_conflict(session, reason="concurrent_bracket_conflict")


@router.get(
    "/entry/image",
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
def image(
    user: User = Depends(get_current_user), session: Session = Depends(get_session)
) -> Response:
    """The caller's own bracket as a PNG, the same image the bot posts."""
    card = service.own_card(session, user)
    return Response(
        render_bracket(card),
        media_type="image/png",
        headers={
            "Content-Disposition": f'attachment; filename="bracket-{card.season}.png"',
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/leaderboard", response_model=PostseasonLeaderboard)
def read_leaderboard(
    user: User = Depends(get_current_user), session: Session = Depends(get_session)
) -> PostseasonLeaderboard:
    """Everyone's score and bracket; only a head count until brackets lock."""
    state = _require_state(session)
    rows = service.leaderboard(session, state)
    actual = state.actual
    return PostseasonLeaderboard(
        season=state.season,
        locked=state.locked,
        players=len(rows),
        rows=[
            PostseasonLeaderboardRow(
                is_me=row.user.id == user.id,
                display_name=row.user.display_name,
                discord_id=str(row.user.discord_id) if row.user.discord_id is not None else None,
                discord_avatar_hash=row.user.discord_avatar_hash,
                rank=row.rank,
                points={str(r): p for r, p in row.score.points.items()},
                total=row.score.total,
                best_possible=row.score.best_possible,
                champion_team_id=row.score.champion,
                champion_alive=row.score.champion_alive,
                seeds=row.entry.seeds,
                games=[
                    PostseasonBracketGame(
                        round=g.round,
                        conference=g.conference,
                        home_team_id=g.home,
                        away_team_id=g.away,
                        winner_team_id=g.winner,
                        points=pick_points(g, actual),
                        value=pick_value(g, actual),
                    )
                    for g in row.games
                ],
            )
            for row in rows
        ]
        if state.locked
        else [],
    )
