"""Post every player's bracket image to the chat channel after the lock (issue #452).

``PostseasonEntry.posted_at`` is the latch, set per message right after Discord accepts
it. A restart or an error therefore only repeats what was never confirmed.
"""

from __future__ import annotations

import asyncio
from io import BytesIO

import discord
import structlog

from app.bot import db_bridge
from app.bot.bracket_image import render_bracket
from app.bot.notifier import resolve_channel

logger = structlog.get_logger(__name__)

# Discord's limit of attachments per message.
BATCH = 10
# A bracket that cannot be drawn is retried this often, then left until a restart.
MAX_RENDER_ATTEMPTS = 3
ANNOUNCEMENT = "Brackets are locked. Here is what everyone picked. Good luck!"

_render_failures: dict[int, int] = {}


async def post_brackets(client, settings) -> int:
    """Post what is due; returns how many brackets were posted.

    Never on a demo site: jumping its stages crosses the lock again and again.
    """
    if settings.is_demo_data:
        return 0
    found = await db_bridge.get_unposted_brackets_async()
    if not found.cards:
        return 0
    channel = resolve_channel(
        client.get_guild(settings.discord_guild_id), settings.discord_chat_channel
    )
    if channel is None:
        return 0

    drawn: list[tuple[int, str, bytes]] = []
    for card in found.cards:
        if _render_failures.get(card.entry_id, 0) >= MAX_RENDER_ATTEMPTS:
            continue
        try:
            image = await asyncio.to_thread(render_bracket, card)
        except Exception:
            _render_failures[card.entry_id] = _render_failures.get(card.entry_id, 0) + 1
            logger.warning("bracket_render_failed", entry_id=card.entry_id, exc_info=True)
            continue
        drawn.append((card.entry_id, card.display_name, image))

    for start in range(0, len(drawn), BATCH):
        batch = drawn[start : start + BATCH]
        await channel.send(
            ANNOUNCEMENT if found.first and start == 0 else None,
            files=[
                discord.File(
                    BytesIO(image),
                    filename=f"bracket-{entry_id}.png",
                    description=f"{name}'s postseason bracket"[:1024],
                )
                for entry_id, name, image in batch
            ],
            allowed_mentions=discord.AllowedMentions.none(),
        )
        await db_bridge.mark_brackets_posted_async([entry_id for entry_id, _, _ in batch])
    if drawn:
        logger.info("brackets_posted", count=len(drawn))
    return len(drawn)
