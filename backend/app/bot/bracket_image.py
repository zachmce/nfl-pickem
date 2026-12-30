"""Draw one player's bracket as a PNG for Discord or a download (pure: data in, bytes out).

An SVG is built here and rendered by resvg. Square, because Discord crops several
attachments in one message to a square grid. Teams are shown by name and color, so no
logo has to be fetched.
"""

from __future__ import annotations

from html import escape
from pathlib import Path

import resvg_py

from app.bot.team_emoji import NEUTRAL_EMBED_COLOR, resolve_team_color
from app.services.postseason import BracketCard, CardGame, CardTeam
from app.services.postseason_bracket import (
    CONFERENCE,
    CONFERENCES,
    DIVISIONAL,
    SUPER_BOWL,
    WILD_CARD,
)

SIZE = 1200
_MARGIN = 40
_GAP = 24
_ROW = 52
_GAME = 2 * _ROW
_GAME_GAP = 12
_MAX_NAME = 72

_INK = "#111827"
_MUTED = "#646c7a"
_LINE = "#d1d5db"
_PANEL = "#f4f5f7"
_WHITE = "#ffffff"

_FONTS = [
    str(Path(__file__).with_name("fonts") / f"Inter-{weight}.ttf") for weight in ("Regular", "Bold")
]
_ROUND_TITLES = {WILD_CARD: "Wild Card", DIVISIONAL: "Divisional", CONFERENCE: "Championship"}


def _text(
    x: float,
    y: float,
    text: str,
    size: int,
    fill: str,
    *,
    bold: bool = False,
    anchor: str = "start",
) -> str:
    """One line of text, vertically centered on ``y``."""
    weight = 700 if bold else 400
    return (
        f'<text x="{x}" y="{y + size * 0.36:.1f}" font-size="{size}" font-weight="{weight}" '
        f'fill="{fill}" text-anchor="{anchor}">{escape(text)}</text>'
    )


def _box(x: float, y: float, width: float, height: float, fill: str, *, line: bool = False) -> str:
    stroke = f' stroke="{_LINE}" stroke-width="2"' if line else ""
    return (
        f'<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="10" fill="{fill}"{stroke}/>'
    )


def _colors(team: CardTeam) -> tuple[str, str]:
    """The team's color and black or white, whichever reads better on it."""
    value = resolve_team_color(team.abbreviation) or NEUTRAL_EMBED_COLOR
    red, green, blue = value >> 16 & 255, value >> 8 & 255, value & 255
    light = 0.299 * red + 0.587 * green + 0.114 * blue > 150
    return f"#{value:06x}", _INK if light else _WHITE


def _printable(name: str) -> str:
    """``name`` on one line in scripts Inter has (Latin, Greek, Cyrillic); emoji are dropped."""
    drawn = "".join(
        c if c.isprintable() else " " for c in name if c < "\u0530" or "\u2010" <= c <= "\u2027"
    )
    clean = " ".join(drawn.split()) or "Player"
    return clean if len(clean) <= _MAX_NAME else clean[: _MAX_NAME - 1].rstrip() + "…"


def _game(x: int, y: int, width: int, game: CardGame) -> list[str]:
    if game.winner is None:
        return [
            _box(x, y, width, _GAME, _PANEL, line=True),
            _text(x + width / 2, y + _GAME / 2, "No pick", 26, _MUTED, anchor="middle"),
        ]
    parts = [_box(x, y, width, _GAME, _WHITE, line=True)]
    for i, team in enumerate((game.away, game.home)):
        if team is None:
            continue
        top = y + i * _ROW
        won = team == game.winner
        color, ink = _colors(team)
        if won:
            parts.append(_box(x, top, width, _ROW, color))
        else:
            ink = _MUTED
        middle = top + _ROW / 2
        parts.append(_text(x + 26, middle, str(team.seed), 22, ink, bold=won, anchor="middle"))
        parts.append(_text(x + 50, middle, team.nickname, 28, ink, bold=won))
    return parts


def _conference(top: int, name: str, games: list[CardGame]) -> list[str]:
    parts = [_text(_MARGIN, top + 18, name, 32, _INK, bold=True)]
    width = (SIZE - 2 * _MARGIN - 2 * _GAP) // 3
    step = _GAME + _GAME_GAP
    height = 3 * step - _GAME_GAP
    for column, round_ in enumerate((WILD_CARD, DIVISIONAL, CONFERENCE)):
        x = _MARGIN + column * (width + _GAP)
        parts.append(_text(x, top + 57, _ROUND_TITLES[round_], 22, _MUTED))
        played = [g for g in games if g.round == round_]
        used = len(played) * step - _GAME_GAP
        for i, game in enumerate(played):
            parts += _game(x, top + 78 + (height - used) // 2 + i * step, width, game)
    return parts


def _champion(final: CardGame) -> list[str]:
    """The headline: a full-width band in the champion's color."""
    top, height, width = 144, 140, SIZE - 2 * _MARGIN
    if final.winner is None:
        return [
            _box(_MARGIN, top, width, height, _PANEL),
            _text(_MARGIN + 28, top + 70, "No champion picked", 44, _MUTED),
        ]
    color, ink = _colors(final.winner)
    name = final.winner.display_name
    parts = [
        _box(_MARGIN, top, width, height, color),
        _text(_MARGIN + 28, top + 34, "Super Bowl champion", 24, ink),
        _text(_MARGIN + 28, top + 90, name, 64 if len(name) <= 18 else 54, ink, bold=True),
    ]
    loser = final.away if final.winner == final.home else final.home
    if loser is not None:
        right = SIZE - _MARGIN - 28
        parts.append(_text(right, top + 90, f"over the {loser.nickname}", 32, ink, anchor="end"))
    return parts


def render_bracket(card: BracketCard) -> bytes:
    """The bracket of ``card`` as PNG bytes."""
    name = _printable(card.display_name)
    # Inter Bold averages about 0.6 em a character: shrink a long name to one line.
    size = max(24, min(54, int((SIZE - 2 * _MARGIN) / (0.62 * len(name)))))
    parts = [
        _text(_MARGIN, 48, f"{card.season} postseason bracket", 24, _MUTED),
        _text(_MARGIN, 98, name, size, _INK, bold=True),
        *_champion(next(g for g in card.games if g.round == SUPER_BOWL)),
    ]
    for i, conference in enumerate(CONFERENCES):
        games = [g for g in card.games if g.conference == conference]
        parts += _conference(312 + i * 448, conference, games)
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{SIZE}" height="{SIZE}" '
        f'font-family="Inter">{"".join(parts)}</svg>'
    )
    return bytes(
        resvg_py.svg_to_bytes(
            svg_string=svg,
            background=_WHITE,
            skip_system_fonts=True,
            font_files=_FONTS,
            font_family="Inter",
        )
    )
