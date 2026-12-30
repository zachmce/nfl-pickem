"""Issue #452: bracket images are posted once, after the lock, in batches."""

import unittest
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.bot import bracket_post
from app.bot.bracket_image import SIZE, _printable, render_bracket
from app.demo.stage import jump_to_stage
from app.models import GameStatus, PostseasonEntry, PostseasonGame, User
from app.seeds.demo import seed_demo
from app.services.postseason import (
    BracketCard,
    CardGame,
    CardTeam,
    UnpostedBrackets,
    load_state,
    mark_brackets_posted,
    unposted_brackets,
)

BILLS = CardTeam("BUF", "Buffalo Bills", 6)
JAGUARS = CardTeam("JAX", "Jacksonville Jaguars", 3)


def card(entry_id: int = 1, name: str = "Zoe", winner: CardTeam | None = BILLS) -> BracketCard:
    games = [
        CardGame(round_, conference, JAGUARS, BILLS, winner)
        for conference in ("AFC", "NFC")
        for round_ in (1, 1, 1, 2, 2, 3)
    ]
    return BracketCard(entry_id, 2026, name, (*games, CardGame(4, None, JAGUARS, BILLS, winner)))


class UnpostedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.engine = create_engine("sqlite://", poolclass=StaticPool)
        SQLModel.metadata.create_all(cls.engine)
        with Session(cls.engine) as session:
            seed_demo(session)
            jump_to_stage(session, "field_set")
        cls.addClassCleanup(cls.engine.dispose)

    def setUp(self) -> None:
        # Never committed, so every test starts from the same rows.
        self.session = Session(self.engine)
        self.addCleanup(self.session.close)
        state = load_state(self.session)
        assert state is not None and state.locks_at is not None
        self.lock = state.locks_at

    def test_nothing_before_the_lock_or_in_the_minute_after(self) -> None:
        for offset in (timedelta(days=-1), timedelta(seconds=-1), timedelta(seconds=59)):
            found = unposted_brackets(self.session, now=self.lock + offset)
            self.assertEqual(found.cards, (), offset)

    def test_every_bracket_after_the_lock(self) -> None:
        found = unposted_brackets(self.session, now=self.lock + timedelta(minutes=1))
        self.assertTrue(found.first)
        self.assertEqual(
            [c.display_name for c in found.cards],
            ["bot_alice", "bot_bob", "bot_carol", "bot_dave", "bot_erin"],
        )
        self.assertTrue(all(len(c.games) == 13 for c in found.cards))

    def test_posted_brackets_do_not_come_back(self) -> None:
        now = self.lock + timedelta(hours=1)
        cards = unposted_brackets(self.session, now=now).cards
        mark_brackets_posted(self.session, [c.entry_id for c in cards[:2]], now=now)
        rest = unposted_brackets(self.session, now=now)
        self.assertEqual((len(rest.cards), rest.first), (3, False))
        mark_brackets_posted(self.session, [c.entry_id for c in rest.cards], now=now)
        self.assertEqual(unposted_brackets(self.session, now=now).cards, ())

    def test_placeholder_kickoff_waits_until_a_game_starts(self) -> None:
        games = self.session.exec(select(PostseasonGame).where(PostseasonGame.round == 1)).all()
        for game in games:
            game.kickoff_time_known = False
        now = self.lock + timedelta(hours=1)
        self.assertEqual(unposted_brackets(self.session, now=now).cards, ())
        games[0].status = GameStatus.IN_PROGRESS
        self.assertEqual(len(unposted_brackets(self.session, now=now).cards), 5)

    def test_players_without_picks_or_inactive_are_left_out(self) -> None:
        def user(name: str) -> User:
            return self.session.exec(select(User).where(User.display_name == name)).one()

        entry = self.session.exec(
            select(PostseasonEntry).where(PostseasonEntry.user_id == user("bot_alice").id)
        ).one()
        entry.picks = {}
        user("bot_bob").is_active = False
        self.session.flush()
        found = unposted_brackets(self.session, now=self.lock + timedelta(hours=1))
        self.assertEqual(
            [c.display_name for c in found.cards], ["bot_carol", "bot_dave", "bot_erin"]
        )


class RenderTests(unittest.TestCase):
    def test_full_partial_and_empty_brackets_draw(self) -> None:
        empty = [CardGame(g.round, g.conference, None, None, None) for g in card().games]
        for item in (
            card(),
            card(winner=None),
            card(name="🏈" * 40),
            card(name="W" * 100),
            card(name=""),
            card(name="bad\x00\ud800name"),
            BracketCard(1, 2026, "Zoe", tuple(empty)),
        ):
            png = render_bracket(item)
            self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
            width, height = int.from_bytes(png[16:20]), int.from_bytes(png[20:24])
            self.assertEqual((width, height), (SIZE, SIZE))

    def test_names_are_escaped_and_cleaned(self) -> None:
        plain = render_bracket(card(name="Zoe"))
        self.assertNotEqual(render_bracket(card(name="</text><rect/> & <b>")), plain)
        self.assertEqual(_printable("a\x00b\n  c"), "a b c")
        self.assertEqual(len(_printable("x" * 100)), 72)
        self.assertEqual(_printable("Žoë 🏈 O’Neil"), "Žoë O’Neil")
        self.assertEqual(_printable("🏈"), "Player")


class PostTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.events: list[tuple] = []
        self.found = UnpostedBrackets((), first=True)
        self.fail_send_at: int | None = None
        test = self

        class Channel:
            id, name = 1, "pickem-chat"

            async def send(self, content=None, *, files, allowed_mentions):
                if test.fail_send_at == sum(e[0] == "send" for e in test.events):
                    raise RuntimeError("discord is down")
                test.events.append(("send", content, [f.filename for f in files]))

        self.channels: list = [Channel()]
        self.client = SimpleNamespace(get_guild=lambda _id: SimpleNamespace(channels=self.channels))
        self.settings = SimpleNamespace(
            is_demo_data=False, discord_guild_id=9, discord_chat_channel="pickem-chat"
        )

        async def unposted():
            return self.found

        async def mark(ids):
            self.events.append(("mark", ids))

        async def shares():
            return self.found.cards

        async def mark_shared(entry_id):
            self.events.append(("shared", entry_id))

        for name, fake in (
            ("get_unposted_brackets_async", unposted),
            ("mark_brackets_posted_async", mark),
            ("get_unposted_shares_async", shares),
            ("mark_bracket_shared_async", mark_shared),
        ):
            patcher = patch.object(bracket_post.db_bridge, name, fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.dict(bracket_post._render_failures, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def run_once(self) -> int:
        return await bracket_post.post_brackets(self.client, self.settings)

    def cards(self, count: int) -> tuple[BracketCard, ...]:
        return tuple(card(i, f"Player {i}") for i in range(1, count + 1))

    async def test_batches_of_ten_each_marked_after_its_message(self) -> None:
        self.found = UnpostedBrackets(self.cards(12), first=True)
        with patch.object(bracket_post, "render_bracket", return_value=b"png"):
            self.assertEqual(await self.run_once(), 12)
        self.assertEqual([e[0] for e in self.events], ["send", "mark", "send", "mark"])
        self.assertEqual(self.events[0][1], bracket_post.ANNOUNCEMENT)
        self.assertEqual(len(self.events[0][2]), 10)
        self.assertIsNone(self.events[2][1])
        self.assertEqual(self.events[3][1], [11, 12])

    async def test_failed_message_is_not_marked(self) -> None:
        self.found = UnpostedBrackets(self.cards(12), first=True)
        self.fail_send_at = 1
        with (
            patch.object(bracket_post, "render_bracket", return_value=b"png"),
            self.assertRaises(RuntimeError),
        ):
            await self.run_once()
        self.assertEqual(self.events[-1], ("mark", list(range(1, 11))))

    async def test_no_second_announcement(self) -> None:
        self.found = UnpostedBrackets(self.cards(1), first=False)
        await self.run_once()
        self.assertIsNone(self.events[0][1])

    async def test_one_broken_image_does_not_stop_the_others(self) -> None:
        self.found = UnpostedBrackets(self.cards(3), first=True)
        attempts = []

        def draw(item):
            attempts.append(item.entry_id)
            if item.entry_id == 2:
                raise ValueError("bad")
            return b"png"

        with patch.object(bracket_post, "render_bracket", draw):
            self.assertEqual(await self.run_once(), 2)
            self.assertEqual(self.events[-1], ("mark", [1, 3]))
            for _ in range(5):
                await self.run_once()
        self.assertEqual(attempts.count(2), bracket_post.MAX_RENDER_ATTEMPTS)

    async def test_shares_go_out_one_by_one_and_a_failed_one_is_kept(self) -> None:
        self.found = UnpostedBrackets((card(1, "*Zoe*"), card(2, "Max")), first=True)
        self.fail_send_at = 1
        with (
            patch.object(bracket_post, "render_bracket", return_value=b"png"),
            self.assertRaises(RuntimeError),
        ):
            await bracket_post.post_shares(self.client, self.settings)
        self.assertEqual([e[0] for e in self.events], ["send", "shared"])
        self.assertIn(r"**\*Zoe\***", self.events[0][1])
        self.assertEqual(self.events[1][1], 1)

    async def test_demo_and_missing_channel_share_nothing(self) -> None:
        self.found = UnpostedBrackets(self.cards(1), first=True)
        self.settings.is_demo_data = True
        self.assertEqual(await bracket_post.post_shares(self.client, self.settings), 0)
        self.settings.is_demo_data = False
        self.channels.clear()
        self.assertEqual(await bracket_post.post_shares(self.client, self.settings), 0)
        self.assertEqual(self.events, [])

    async def test_demo_missing_channel_and_nothing_due_post_nothing(self) -> None:
        self.assertEqual(await self.run_once(), 0)
        self.found = UnpostedBrackets(self.cards(1), first=True)
        self.settings.is_demo_data = True
        self.assertEqual(await self.run_once(), 0)
        self.settings.is_demo_data = False
        self.channels.clear()
        self.assertEqual(await self.run_once(), 0)
        self.assertEqual(self.events, [])
