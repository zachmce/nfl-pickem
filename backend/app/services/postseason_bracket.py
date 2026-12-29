"""Pure postseason bracket rules: matchups, pick pruning and scoring. No I/O.

The NFL reseeds after the Wild Card round, so a bracket is not a fixed tree: the
matchups of each round follow from the seeds (1-7) and the winners picked so far.
Everything here works on team ids and seed lists; ``frontend/src/lib/postseason.ts``
carries the same matchup rules for the pick page, so change both together.
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass

CONFERENCES = ("AFC", "NFC")
WILD_CARD, DIVISIONAL, CONFERENCE, SUPER_BOWL = 1, 2, 3, 4
ROUNDS: tuple[int, ...] = (WILD_CARD, DIVISIONAL, CONFERENCE, SUPER_BOWL)
GAMES_PER_ROUND = {WILD_CARD: 6, DIVISIONAL: 4, CONFERENCE: 2, SUPER_BOWL: 1}
SEEDS_PER_CONFERENCE = 7
DIVISION_WINNERS = 4

# Points for a team winning its round. HALF applies when the player had that team
# beating a different opponent; a champion always scores in full, and Wild Card
# matchups are already set when brackets lock.
FULL_POINTS = {WILD_CARD: 1, DIVISIONAL: 2, CONFERENCE: 4, SUPER_BOWL: 8}
HALF_POINTS = {**FULL_POINTS, DIVISIONAL: 1, CONFERENCE: 2}

# abbreviation -> (conference, division)
DIVISIONS: dict[str, tuple[str, str]] = {
    abbr: (conference, division)
    for conference, division, teams in (
        ("AFC", "East", "BUF MIA NE NYJ"),
        ("AFC", "North", "BAL CIN CLE PIT"),
        ("AFC", "South", "HOU IND JAX TEN"),
        ("AFC", "West", "DEN KC LAC LV"),
        ("NFC", "East", "DAL NYG PHI WSH"),
        ("NFC", "North", "CHI DET GB MIN"),
        ("NFC", "South", "ATL CAR NO TB"),
        ("NFC", "West", "ARI LAR SEA SF"),
    )
    for abbr in teams.split()
}

type Seeds = Mapping[str, Sequence[int | None]]
type Picks = Mapping[int, Collection[int]]


@dataclass(frozen=True)
class BracketGame:
    """One game of a player's bracket; ``winner`` is the player's pick."""

    round: int
    conference: str | None
    slot: int
    home: int | None = None
    away: int | None = None
    winner: int | None = None

    @property
    def ready(self) -> bool:
        return self.home is not None and self.away is not None


@dataclass(frozen=True)
class ActualGame:
    """One real playoff game; ``winner`` is None until it is final."""

    round: int
    home: int | None
    away: int | None
    winner: int | None = None


def is_complete(seeds: Sequence[int | None]) -> bool:
    return len(seeds) == SEEDS_PER_CONFERENCE and all(s is not None for s in seeds)


def _game(
    round_: int, conference: str | None, slot: int, home: int | None, away: int | None, picks: Picks
) -> BracketGame:
    winner = None
    if home is not None and away is not None:
        picked = [t for t in (home, away) if t in picks.get(round_, ())]
        # Both picked happens when the real seeds pair two teams the player had
        # winning separate games: that game needs a new pick.
        winner = picked[0] if len(picked) == 1 else None
    return BracketGame(round_, conference, slot, home, away, winner)


def _conference_games(
    conference: str, seeds: Sequence[int | None], picks: Picks
) -> list[BracketGame]:
    full = is_complete(seeds)
    rank = {team: i for i, team in enumerate(seeds)} if full else {}

    def play(round_: int, pairs: Iterable[tuple[int | None, int | None]]) -> list[BracketGame]:
        return [_game(round_, conference, i, h, a, picks) for i, (h, a) in enumerate(pairs)]

    def advancing(games: list[BracketGame]) -> list[int] | None:
        """The round's winners, best seed first, or None while any is open."""
        winners = [g.winner for g in games if g.winner is not None]
        return sorted(winners, key=lambda t: rank[t]) if len(winners) == len(games) else None

    # Seeds 2v7, 3v6, 4v5; the 1 seed has the bye.
    wild = play(WILD_CARD, [(seeds[i], seeds[7 - i]) if full else (None, None) for i in (1, 2, 3)])
    won = advancing(wild)
    # Reseed: the 1 seed hosts the lowest seed left, the other two meet.
    divisional = play(
        DIVISIONAL,
        [
            (seeds[0] if full else None, won[2] if won else None),
            (won[0], won[1]) if won else (None, None),
        ],
    )
    left = advancing(divisional)
    return [*wild, *divisional, *play(CONFERENCE, [(left[0], left[1]) if left else (None, None)])]


def build_bracket(seeds: Seeds, picks: Picks) -> list[BracketGame]:
    """All 13 games of a bracket, matchups derived from ``seeds`` and ``picks``."""
    games: list[BracketGame] = []
    for conference in CONFERENCES:
        games += _conference_games(conference, seeds.get(conference, ()), picks)
    champions = {g.conference: g.winner for g in games if g.round == CONFERENCE}
    games.append(_game(SUPER_BOWL, None, 0, champions["AFC"], champions["NFC"], picks))
    return games


def prune_picks(seeds: Seeds, picks: Picks) -> dict[int, list[int]]:
    """Drop picks that no longer fit, keeping those whose round is still undecided.

    A round is only pruned once all of its matchups in that conference are known, so
    one game that needs a new pick never wipes the later rounds.
    """
    member = {t: c for c in CONFERENCES for t in seeds.get(c, ()) if t is not None}
    games = build_bracket(seeds, picks)
    # Teams this bracket already has losing cannot win a later round.
    lost_in = {
        (g.away if g.winner == g.home else g.home): g.round for g in games if g.winner is not None
    }
    kept: dict[int, list[int]] = {}
    for round_ in ROUNDS:
        played = [g for g in games if g.round == round_]
        keep = {g.winner for g in played if g.winner is not None}
        settled = {
            c
            for c in (*CONFERENCES, None)
            if (own := [g for g in played if g.conference == c]) and all(g.ready for g in own)
        }
        for team in picks.get(round_, ()):
            if lost_in.get(team, SUPER_BOWL + 1) <= round_:
                continue
            conference = None if round_ == SUPER_BOWL else member.get(team)
            if conference not in settled and _open(seeds, team, member):
                keep.add(team)
        kept[round_] = sorted(keep)
    return kept


def _open(seeds: Seeds, team: int, member: Mapping[int, str]) -> bool:
    """Whether ``team`` can still be in the bracket: seeded, or seeds are unfinished."""
    return team in member or not all(is_complete(seeds.get(c, ())) for c in CONFERENCES)


@dataclass(frozen=True)
class BracketScore:
    points: dict[int, int]
    best_possible: int
    champion: int | None
    champion_alive: bool

    @property
    def total(self) -> int:
        return sum(self.points.values())


def pick_points(game: BracketGame, actual: Sequence[ActualGame]) -> int | None:
    """Points earned by one picked game, or None while its team can still win it."""
    if game.winner is None:
        return 0
    if any(a.winner == game.winner and a.round == game.round for a in actual):
        return _value(game, actual)
    lost = any(a.winner is not None and game.winner in (a.home, a.away) and a.winner != game.winner
               for a in actual)  # fmt: skip
    return 0 if lost else None


def _value(game: BracketGame, actual: Sequence[ActualGame]) -> int:
    """What the pick is worth (or can still be worth) given the opponents so far."""
    opponent = game.away if game.winner == game.home else game.home
    real = next(
        (a for a in actual if a.round == game.round and game.winner in (a.home, a.away)), None
    )
    if real is not None and real.home is not None and real.away is not None:
        matched = opponent in (real.home, real.away)
    else:
        matched = not any(
            a.winner is not None and opponent in (a.home, a.away) and a.winner != opponent
            for a in actual
        )
    return (FULL_POINTS if matched else HALF_POINTS)[game.round]


def pick_value(game: BracketGame, actual: Sequence[ActualGame]) -> int:
    """Points earned if decided, else the most the pick can still earn."""
    earned = pick_points(game, actual)
    return _value(game, actual) if earned is None else earned


def score_bracket(games: Sequence[BracketGame], actual: Sequence[ActualGame]) -> BracketScore:
    points: dict[int, int] = dict.fromkeys(ROUNDS, 0)
    best = 0
    for game in games:
        points[game.round] += pick_points(game, actual) or 0
        best += pick_value(game, actual)
    final = next((g for g in games if g.round == SUPER_BOWL), None)
    champion = final.winner if final else None
    alive = final is not None and champion is not None and pick_points(final, actual) != 0
    return BracketScore(points, best, champion, alive)
