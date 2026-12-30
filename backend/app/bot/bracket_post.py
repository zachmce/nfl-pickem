"""Post bracket images to the chat channel.

Everyone's goes out after the lock (issue #452); before it, a player can have their own
posted once. ``PostseasonEntry.posted_at`` and ``shared_at`` are the latches, set per
message right after Discord accepts it. A restart or an error therefore only repeats what
was never confirmed.
"""

from __future__ import annotations

import asyncio
from io import BytesIO

import discord
import structlog

from app.bot import db_bridge
from app.bot.bracket_image import render_bracket
from app.bot.notifier import resolve_channel
from app.services.postseason import BracketCard

logger = structlog.get_logger(__name__)

# Discord's limit of attachments per message.
BATCH = 10
# A bracket that cannot be drawn is retried this often, then left until a restart.
MAX_RENDER_ATTEMPTS = 3
ANNOUNCEMENT = "Brackets are locked. Here is what everyone picked. Good luck!"

_render_failures: dict[BracketCard, int] = {}


async def _draw(card: BracketCard) -> bytes | None:
    """The image, or None when it cannot be drawn."""
    if _render_failures.get(card, 0) >= MAX_RENDER_ATTEMPTS:
        return None
    try:
        return await asyncio.to_thread(render_bracket, card)
    except Exception:
        _render_failures[card] = _render_failures.get(card, 0) + 1
        logger.warning("bracket_render_failed", entry_id=card.entry_id, exc_info=True)
        return None


def _file(entry_id: int, name: str, image: bytes) -> discord.File:
    return discord.File(
        BytesIO(image),
        filename=f"bracket-{entry_id}.png",
        description=f"{name}'s postseason bracket"[:1024],
    )


def _channel(client, settings):
    return resolve_channel(
        client.get_guild(settings.discord_guild_id), settings.discord_chat_channel
    )


async def post_shares(client, settings) -> int:
    """Post the brackets players asked to show off early; returns how many."""
    if settings.is_demo_data:
        return 0
    cards = await db_bridge.get_unposted_shares_async()
    channel = _channel(client, settings) if cards else None
    if channel is None:
        return 0
    posted = 0
    for card in cards:
        image = await _draw(card)
        if image is None:
            continue
        name = discord.utils.escape_markdown(card.display_name)
        await channel.send(
            f"**{name}** is showing off a postseason bracket. "
            "It can still change until brackets lock.",
            files=[_file(card.entry_id, card.display_name, image)],
            allowed_mentions=discord.AllowedMentions.none(),
        )
        await db_bridge.mark_bracket_shared_async(card.entry_id)
        posted += 1
    if posted:
        logger.info("bracket_shares_posted", count=posted)
    return posted


async def post_brackets(client, settings) -> int:
    """Post what is due; returns how many brackets were posted.

    Never on a demo site: jumping its stages crosses the lock again and again.
    """
    if settings.is_demo_data:
        return 0
    found = await db_bridge.get_unposted_brackets_async()
    if not found.cards:
        return 0
    channel = _channel(client, settings)
    if channel is None:
        return 0

    drawn: list[tuple[int, str, bytes]] = []
    for card in found.cards:
        image = await _draw(card)
        if image is not None:
            drawn.append((card.entry_id, card.display_name, image))

    for start in range(0, len(drawn), BATCH):
        batch = drawn[start : start + BATCH]
        await channel.send(
            ANNOUNCEMENT if found.first and start == 0 else None,
            files=[_file(*item) for item in batch],
            allowed_mentions=discord.AllowedMentions.none(),
        )
        await db_bridge.mark_brackets_posted_async([entry_id for entry_id, _, _ in batch])
    if drawn:
        logger.info("brackets_posted", count=len(drawn))
    return len(drawn)
