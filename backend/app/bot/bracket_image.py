"""Draw one player's bracket as a PNG for Discord (pure: data in, bytes out).

Square, because Discord crops several attachments in one message to a square grid.
Teams are shown by name and color, so no logo has to be fetched.
"""

from __future__ import annotations

from functools import lru_cache
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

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

_INK = (17, 24, 39)
_MUTED = (100, 108, 122)
_LINE = (209, 213, 219)
_PANEL = (244, 245, 247)
_WHITE = (255, 255, 255)

_FONTS = Path(__file__).with_name("fonts")
_ROUND_TITLES = {WILD_CARD: "Wild Card", DIVISIONAL: "Divisional", CONFERENCE: "Championship"}


@lru_cache
def _font(size: int, *, bold: bool = False) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(_FONTS / f"Inter-{'Bold' if bold else 'Regular'}.ttf", size)


def _fit(draw: ImageDraw.ImageDraw, text: str, width: float, size: int) -> ImageFont.FreeTypeFont:
    """The bold font at ``size``, shrunk until ``text`` fits (not below 24)."""
    while size > 24 and draw.textlength(text, font=_font(size, bold=True)) > width:
        size -= 2
    return _font(size, bold=True)


def _glyph(font: ImageFont.FreeTypeFont, char: str) -> bytes:
    return bytes(font.getmask(char))  # pyright: ignore[reportArgumentType]


def _drawable(text: str) -> str:
    """``text`` without characters the font lacks (emoji, mostly); they print as boxes."""
    font = _font(24, bold=True)
    missing = _glyph(font, "\uffff")
    kept = "".join(c for c in text if c == " " or _glyph(font, c) != missing)
    return " ".join(kept.split()) or "Player"


def _clip(draw: ImageDraw.ImageDraw, text: str, width: float, font: ImageFont.FreeTypeFont) -> str:
    if draw.textlength(text, font=font) <= width:
        return text
    while text and draw.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text.rstrip() + "…"


def _color(team: CardTeam) -> tuple[int, int, int]:
    value = resolve_team_color(team.abbreviation) or NEUTRAL_EMBED_COLOR
    return (value >> 16 & 255, value >> 8 & 255, value & 255)


def _on(color: tuple[int, int, int]) -> tuple[int, int, int]:
    """Black or white text, whichever reads better on ``color``."""
    red, green, blue = color
    return _INK if 0.299 * red + 0.587 * green + 0.114 * blue > 150 else _WHITE


def _game(draw: ImageDraw.ImageDraw, x: int, y: int, width: int, game: CardGame) -> None:
    box = (x, y, x + width, y + _GAME)
    if game.winner is None:
        draw.rounded_rectangle(box, radius=10, fill=_PANEL, outline=_LINE, width=2)
        draw.text((x + width / 2, y + _GAME / 2), "No pick", _MUTED, font=_font(26), anchor="mm")
        return
    draw.rounded_rectangle(box, radius=10, fill=_WHITE, outline=_LINE, width=2)
    for i, team in enumerate((game.away, game.home)):
        if team is None:
            continue
        top = y + i * _ROW
        won = team == game.winner
        if won:
            draw.rounded_rectangle((x, top, x + width, top + _ROW), radius=10, fill=_color(team))
        color = _on(_color(team)) if won else _MUTED
        middle = top + _ROW / 2
        draw.text((x + 26, middle), str(team.seed), color, font=_font(22, bold=won), anchor="mm")
        draw.text((x + 50, middle), team.nickname, color, font=_font(28, bold=won), anchor="lm")


def _conference(draw: ImageDraw.ImageDraw, top: int, name: str, games: list[CardGame]) -> int:
    """Draw one conference and return the y below it."""
    draw.text((_MARGIN, top), name, _INK, font=_font(32, bold=True))
    width = (SIZE - 2 * _MARGIN - 2 * _GAP) // 3
    first = top + 78
    step = _GAME + _GAME_GAP
    height = 3 * step - _GAME_GAP
    for column, round_ in enumerate((WILD_CARD, DIVISIONAL, CONFERENCE)):
        x = _MARGIN + column * (width + _GAP)
        draw.text((x, top + 44), _ROUND_TITLES[round_], _MUTED, font=_font(22))
        played = [g for g in games if g.round == round_]
        used = len(played) * step - _GAME_GAP
        for i, game in enumerate(played):
            _game(draw, x, first + (height - used) // 2 + i * step, width, game)
    return first + height


def render_bracket(card: BracketCard) -> bytes:
    """The bracket of ``card`` as PNG bytes."""
    image = Image.new("RGB", (SIZE, SIZE), _WHITE)
    draw = ImageDraw.Draw(image)
    inner = SIZE - 2 * _MARGIN

    draw.text((_MARGIN, 34), f"{card.season} postseason bracket", _MUTED, font=_font(24))
    name = _drawable(card.display_name)
    font = _fit(draw, name, inner, 54)
    draw.text((_MARGIN, 98), _clip(draw, name, inner, font), _INK, font=font, anchor="lm")

    # The champion is the headline: a full-width band in the team's color.
    final = next(g for g in card.games if g.round == SUPER_BOWL)
    top, bottom = 144, 284
    if final.winner is None:
        draw.rounded_rectangle((_MARGIN, top, SIZE - _MARGIN, bottom), radius=14, fill=_PANEL)
        draw.text((_MARGIN + 28, 214), "No champion picked", _MUTED, font=_font(44), anchor="lm")
    else:
        color = _color(final.winner)
        ink = _on(color)
        draw.rounded_rectangle((_MARGIN, top, SIZE - _MARGIN, bottom), radius=14, fill=color)
        draw.text((_MARGIN + 28, top + 20), "Super Bowl champion", ink, font=_font(24))
        title = _fit(draw, final.winner.display_name, inner - 300, 64)
        draw.text((_MARGIN + 28, top + 92), final.winner.display_name, ink, font=title, anchor="lm")
        loser = final.away if final.winner == final.home else final.home
        if loser is not None:
            line = f"over the {loser.nickname}"
            draw.text((SIZE - _MARGIN - 28, top + 92), line, ink, font=_font(32), anchor="rm")

    y = 312
    for conference in CONFERENCES:
        games = [g for g in card.games if g.conference == conference]
        y = _conference(draw, y, conference, games) + 34

    out = BytesIO()
    image.save(out, "PNG", optimize=True)
    return out.getvalue()
