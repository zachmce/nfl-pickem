"""Request/response models for the postseason bracket."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models import GameStatus

type TeamId = Annotated[int, Field(ge=1, le=2_147_483_647)]
type Round = Literal["1", "2", "3", "4"]


class PostseasonTeam(BaseModel):
    id: int
    abbreviation: str
    display_name: str
    conference: str
    division: str
    wins: int
    losses: int
    ties: int
    seed: int
    eliminated: bool
    clinched_division: bool


class PostseasonGameRead(BaseModel):
    round: int
    home_team_id: int | None
    away_team_id: int | None
    kickoff_at: datetime | None
    kickoff_time_known: bool
    status: GameStatus
    home_score: int | None
    away_score: int | None
    winner_team_id: int | None


class PostseasonRead(BaseModel):
    """Shared state plus the caller's own bracket (never anyone else's)."""

    season: int
    locks_at: datetime | None
    lock_time_known: bool
    locked: bool
    official_seeds: dict[str, list[int | None]] | None
    teams: list[PostseasonTeam]
    games: list[PostseasonGameRead]
    my_seeds: dict[str, list[int | None]]
    my_picks: dict[str, list[int]]
    # The player's one post to Discord before the lock.
    my_share: Literal["available", "queued", "posted"]


class PostseasonEntryWrite(BaseModel):
    """The whole bracket. ``seeds`` is left out once the real field is set."""

    model_config = ConfigDict(extra="forbid")

    seeds: (
        dict[
            Literal["AFC", "NFC"],
            Annotated[list[TeamId | None], Field(min_length=7, max_length=7)],
        ]
        | None
    ) = None
    picks: dict[Round, Annotated[list[TeamId], Field(max_length=32)]]


class PostseasonBracketGame(BaseModel):
    round: int
    conference: str | None
    home_team_id: int | None
    away_team_id: int | None
    winner_team_id: int | None
    # None while undecided; ``value`` is then the most the pick can still earn.
    points: int | None
    value: int


class PostseasonLeaderboardRow(BaseModel):
    """One player. No user id, like the other read endpoints."""

    is_me: bool
    display_name: str
    discord_id: str | None
    discord_avatar_hash: str | None
    rank: int
    points: dict[str, int]
    total: int
    best_possible: int
    champion_team_id: int | None
    champion_alive: bool
    seeds: dict[str, list[int | None]]
    games: list[PostseasonBracketGame]


class PostseasonLeaderboard(BaseModel):
    season: int
    locked: bool
    # Before the lock ``rows`` is empty and only the count is given.
    players: int
    rows: list[PostseasonLeaderboardRow]
