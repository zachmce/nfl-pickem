"""Postseason service, API and demo stages on an in-memory database."""

import json
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.config import settings
from app.db import get_session
from app.demo.stage import STAGES, jump_to_stage
from app.main import app
from app.models import GameStatus, PostseasonEntry, PostseasonGame, Team, User
from app.scoreboard.demo import Demo2025Source, load_postseason_fixture
from app.scoreboard.espn import EspnScoreboardSource, normalize_postseason, normalize_standings
from app.scoreboard.port import PostseasonSource, ScoreboardFetchError
from app.seeds.demo import seed_demo
from app.services.auth import create_session_cookie
from app.services.postseason import (
    load_state,
    mark_bracket_shared,
    refresh_postseason,
    unposted_shares,
)


class PostseasonTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # Seeding a whole season is slow: do it once, copy the database per test.
        cls.template = create_engine("sqlite://", poolclass=StaticPool)
        SQLModel.metadata.create_all(cls.template)
        with Session(cls.template) as session:
            seed_demo(session)
            session.add(User(display_name="zoe", discord_id=101, is_active=True))
            session.add(User(display_name="boss", discord_id=102, is_active=True, is_admin=True))
            session.commit()

    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        source = self.template.raw_connection()
        target = self.engine.raw_connection()
        assert source.driver_connection is not None
        source.driver_connection.backup(target.driver_connection)

        def override():
            with Session(self.engine) as session:
                yield session

        app.dependency_overrides[get_session] = override
        self.addCleanup(app.dependency_overrides.pop, get_session)
        self.client = TestClient(app)
        with Session(self.engine) as session:
            self.team = {t.abbreviation: t.id or 0 for t in session.exec(select(Team)).all()}
        fixture = load_postseason_fixture()
        self.seeds = {c: [self.team[a] for a in fixture["seeds"][c][:7]] for c in ("AFC", "NFC")}

    def jump(self, stage: str) -> None:
        with Session(self.engine) as session:
            jump_to_stage(session, stage)

    def headers(self, name: str = "zoe") -> dict[str, str]:
        with Session(self.engine) as session:
            user = session.exec(select(User).where(User.display_name == name)).one()
            assert user.id is not None
            return {
                "Authorization": f"Bearer {create_session_cookie(user.id, user.session_version)}"
            }

    def get(self, path: str = "", name: str = "zoe"):
        return self.client.get(f"/api/postseason{path}", headers=self.headers(name))

    def put(self, **body):
        return self.client.put("/api/postseason/entry", json=body, headers=self.headers())

    def ids(self, *abbreviations: str) -> list[int]:
        return [self.team[a] for a in abbreviations]

    def picks(self) -> dict[str, list[int]]:
        return {
            "1": self.ids("NE", "BUF", "HOU", "CHI", "SF", "LAR"),
            "2": self.ids("DEN", "NE", "SEA", "LAR"),
            "3": self.ids("NE", "SEA"),
            "4": self.ids("SEA"),
        }

    # --- auth / editing ---------------------------------------------------

    def test_requires_login(self) -> None:
        self.assertEqual(self.client.get("/api/postseason").status_code, 401)
        self.assertEqual(
            self.client.put("/api/postseason/entry", json={"picks": {}}).status_code, 401
        )

    def test_open_long_before_the_playoffs(self) -> None:
        body = self.get().json()
        self.assertFalse(body["locked"])
        self.assertIsNone(body["official_seeds"])
        self.assertEqual(len(body["teams"]), 32)
        self.assertEqual([g["round"] for g in body["games"]], [1] * 6 + [2] * 4 + [3] * 2 + [4])
        self.assertTrue(all(g["home_team_id"] is None for g in body["games"]))
        saved = self.put(seeds=self.seeds, picks=self.picks())
        self.assertEqual(saved.status_code, 200, saved.text)
        again = self.get().json()
        self.assertEqual(again["my_seeds"], self.seeds)
        self.assertEqual(again["my_picks"], {r: sorted(t) for r, t in self.picks().items()})

    def test_partial_seeds_can_be_saved(self) -> None:
        seeds = {"AFC": [self.team["DEN"], *[None] * 6], "NFC": [None] * 7}
        self.assertEqual(self.put(seeds=seeds, picks={}).json()["my_seeds"], seeds)

    def test_bad_seeds_are_rejected(self) -> None:
        good = self.seeds["AFC"]
        for afc in (
            good[:6],
            [good[0], good[0], *good[2:]],
            [self.team["KC"], *good[:3], *good[4:]],  # KC and DEN both as division winners
            [self.team["SEA"], *good[1:]],
            [999999, *good[1:]],
        ):
            response = self.put(seeds={**self.seeds, "AFC": afc}, picks={})
            self.assertEqual(response.status_code, 422, afc)
        self.assertEqual(self.put(picks={"1": [999999]}).status_code, 422)
        self.assertEqual(self.put(picks={"5": []}).status_code, 422)

    # --- the one early post to Discord ---------------------------------------

    def share(self, name: str = "zoe"):
        return self.client.post("/api/postseason/entry/share", headers=self.headers(name))

    def test_share_posts_a_copy_once_until_an_admin_resets_it(self) -> None:
        self.assertEqual(self.client.post("/api/postseason/entry/share").status_code, 401)
        self.assertEqual(self.share().json()["error"]["reason"], "bracket_incomplete")
        self.put(seeds=self.seeds, picks={**self.picks(), "4": []})
        self.assertEqual(self.share().json()["error"]["reason"], "bracket_incomplete")
        self.assertEqual(self.get().json()["my_share"], "available")

        self.put(seeds=self.seeds, picks=self.picks())
        self.assertEqual(self.share().status_code, 204)
        self.assertEqual(self.get().json()["my_share"], "queued")
        self.assertEqual(self.share().json()["error"]["reason"], "already_shared")

        # Changed after the click: the copy is posted, the bracket stays editable.
        changed = self.put(seeds=self.seeds, picks={**self.picks(), "4": self.ids("NE")})
        self.assertEqual(changed.json()["my_picks"]["4"], self.ids("NE"))
        with Session(self.engine) as session:
            (card,) = unposted_shares(session)
            self.assertEqual(card.display_name, "zoe")
            self.assertTrue(all(g.winner for g in card.games))
            final = card.games[-1]
            assert final.winner is not None
            self.assertEqual((final.winner.abbreviation, final.winner.seed), ("SEA", 1))
            mark_bracket_shared(session, card.entry_id)
            session.commit()
            self.assertEqual(unposted_shares(session), ())
        self.assertEqual(self.get().json()["my_share"], "posted")
        self.assertEqual(self.share().status_code, 409)

        def shared() -> dict[str, bool]:
            users = self.client.get("/api/admin/users", headers=self.headers("boss")).json()
            return {u["display_name"]: u["bracket_shared"] for u in users["users"]}

        self.assertEqual({n for n, used in shared().items() if used}, {"zoe"})
        with Session(self.engine) as session:
            zoe = session.exec(select(User).where(User.display_name == "zoe")).one().id
        path = f"/api/admin/users/{zoe}/reset-bracket-share"
        self.assertEqual(self.client.post(path, headers=self.headers()).status_code, 403)
        reset = self.client.post(path, headers=self.headers("boss"))
        self.assertEqual((reset.status_code, reset.json()["bracket_shared"]), (200, False))
        self.assertEqual(self.share().status_code, 204)
        with Session(self.engine) as session:
            (card,) = unposted_shares(session)
            final = card.games[-1]
            assert final.winner is not None
            self.assertEqual(final.winner.abbreviation, "NE")
        missing = self.client.post(
            "/api/admin/users/999999/reset-bracket-share", headers=self.headers("boss")
        )
        self.assertEqual(missing.status_code, 404)

    def test_share_ends_at_the_lock(self) -> None:
        self.put(seeds=self.seeds, picks=self.picks())
        self.assertEqual(self.share().status_code, 204)
        with Session(self.engine) as session:
            state = load_state(session)
            assert state is not None and state.locks_at is not None
            self.assertEqual(len(unposted_shares(session)), 1)
            self.assertEqual(unposted_shares(session, now=state.locks_at), ())
        self.jump("wild_card")
        self.assertEqual(self.share().json()["error"]["reason"], "bracket_locked")

    # --- the bracket image ----------------------------------------------------

    def test_image_is_the_callers_own_bracket(self) -> None:
        self.assertEqual(self.client.get("/api/postseason/entry/image").status_code, 401)
        self.assertEqual(self.get("/entry/image").json()["error"]["reason"], "no_bracket")
        self.put(seeds=self.seeds, picks={**self.picks(), "4": []})
        self.assertEqual(self.get("/entry/image").json()["error"]["reason"], "bracket_incomplete")
        self.put(seeds=self.seeds, picks=self.picks())
        with patch("app.api.postseason.render_bracket", return_value=b"png") as render:
            image = self.get("/entry/image")
        self.assertEqual((image.status_code, image.content), (200, b"png"))
        self.assertEqual(image.headers["content-type"], "image/png")
        self.assertIn("attachment", image.headers["content-disposition"])
        card = render.call_args.args[0]
        self.assertEqual(card.display_name, "zoe")
        self.assertEqual(card.games[-1].winner.abbreviation, "SEA")
        # Downloading does not use up the post to Discord.
        self.assertEqual(self.get().json()["my_share"], "available")
        self.jump("wild_card")
        self.assertEqual(self.get("/entry/image").content[:8], b"\x89PNG\r\n\x1a\n")

    def test_incomplete_image_only_after_the_lock(self) -> None:
        self.put(seeds=self.seeds, picks={**self.picks(), "4": []})
        self.jump("wild_card")
        self.assertEqual(self.get("/entry/image").status_code, 200)

    # --- the real field ----------------------------------------------------

    def test_field_set_uses_real_seeds_and_keeps_the_prediction(self) -> None:
        mine = {**self.seeds, "AFC": self.ids("NE", "DEN", "JAX", "PIT", "HOU", "BUF", "KC")}
        self.put(seeds=mine, picks={"1": self.ids("KC", "BUF", "HOU"), "2": self.ids("NE", "BUF")})
        self.jump("field_set")
        body = self.get().json()
        self.assertEqual(body["official_seeds"], self.seeds)
        self.assertEqual(body["my_seeds"], mine)
        self.assertFalse(body["locked"])
        blocked = self.put(seeds=mine, picks={})
        self.assertEqual(
            (blocked.status_code, blocked.json()["error"]["reason"]), (409, "field_set")
        )
        saved = self.put(picks=body["my_picks"]).json()
        self.assertEqual(saved["my_picks"]["1"], sorted(self.ids("BUF", "HOU")))  # KC is out
        self.assertEqual(saved["my_picks"]["2"], sorted(self.ids("NE", "BUF")))  # still undecided
        self.assertEqual(saved["my_seeds"], mine)

    def test_locks_at_the_first_wild_card_kickoff(self) -> None:
        self.jump("field_set")
        with Session(self.engine) as session:
            state = load_state(session)
            assert state is not None and state.locks_at is not None
            before = load_state(session, now=state.locks_at - timedelta(seconds=1))
            at = load_state(session, now=state.locks_at)
            assert before is not None and at is not None
            self.assertEqual((before.locked, at.locked), (False, True))
        self.jump("wild_card")
        blocked = self.put(picks=self.picks())
        self.assertEqual(
            (blocked.status_code, blocked.json()["error"]["reason"]), (409, "bracket_locked")
        )

    # --- leaderboard ---------------------------------------------------------

    def test_other_brackets_are_hidden_until_the_lock(self) -> None:
        self.jump("field_set")
        body = self.get("/leaderboard").json()
        self.assertEqual((body["locked"], body["players"], body["rows"]), (False, 5, []))
        self.jump("wild_card")
        body = self.get("/leaderboard").json()
        self.assertEqual((body["locked"], len(body["rows"])), (True, 5))
        self.assertNotIn("user_id", body["rows"][0])

    def test_scores_follow_the_real_2025_playoffs(self) -> None:
        self.jump("field_set")
        self.put(picks=self.picks())
        for stage, total, best in (("divisional_done", 14, 30), ("finished", 30, 30)):
            self.jump(stage)
            rows = self.get("/leaderboard").json()["rows"]
            me = next(r for r in rows if r["is_me"])
            self.assertEqual(
                (me["total"], me["best_possible"], me["rank"]), (total, best, 1), stage
            )
            self.assertEqual([r["total"] for r in rows], sorted(r["total"] for r in rows)[::-1])
            self.assertTrue(all(r["total"] <= r["best_possible"] for r in rows))
        self.assertEqual(me["champion_team_id"], self.team["SEA"])

    def test_empty_entries_and_inactive_players_are_left_out(self) -> None:
        self.put(seeds=self.seeds, picks={})
        self.assertEqual(self.get("/leaderboard").json()["players"], 5)
        with Session(self.engine) as session:
            bot = session.exec(select(User).where(User.display_name == "bot_bob")).one()
            bot.is_active = False
            session.add(bot)
            session.commit()
        self.assertEqual(self.get("/leaderboard").json()["players"], 4)

    # --- polling --------------------------------------------------------------

    def test_sources_satisfy_the_port(self) -> None:
        self.assertIsInstance(Demo2025Source(), PostseasonSource)
        self.assertIsInstance(EspnScoreboardSource(), PostseasonSource)

    def test_failed_fetch_keeps_stored_rows(self) -> None:
        class Broken:
            def fetch_postseason_round(self, season, round_):
                raise ScoreboardFetchError("down")

            def fetch_standings(self, season):
                raise ScoreboardFetchError("down")

        with Session(self.engine) as session:
            result = refresh_postseason(session, Broken())
            session.commit()
            self.assertEqual(result, {"rounds": 0, "failed": 3})
            self.assertEqual(len(session.exec(select(PostseasonGame)).all()), 13)

    def test_replaced_placeholder_events_are_removed(self) -> None:
        with Session(self.engine) as session:
            old = session.exec(select(PostseasonGame).where(PostseasonGame.round == 1)).first()
            assert old is not None
            old.espn_event_id = 1
            session.add(old)
            session.flush()
            season = old.season
            anchor_source = _FixedRound(session, season)
            refresh_postseason(session, anchor_source)
            session.commit()
            ids = session.exec(
                select(PostseasonGame.espn_event_id).where(PostseasonGame.round == 1)
            ).all()
            self.assertEqual(len(ids), 6)
            self.assertNotIn(1, ids)

    # --- demo stages -----------------------------------------------------------

    def test_every_stage_lands_where_it_says(self) -> None:
        finals = {"week_18": 0, "field_set": 0, "wild_card": 5, "divisional_done": 10,
                  "super_bowl": 12, "finished": 13}  # fmt: skip
        for stage, expected in finals.items():
            self.jump(stage)
            games = self.get().json()["games"]
            done = sum(g["status"] == GameStatus.FINAL for g in games)
            self.assertEqual(done, expected, stage)

    def test_jumping_back_reopens_the_bracket_and_keeps_it(self) -> None:
        self.put(seeds=self.seeds, picks=self.picks())
        self.jump("finished")
        self.assertTrue(self.get().json()["locked"])
        self.jump("week_18")
        body = self.get().json()
        self.assertFalse(body["locked"])
        self.assertIsNone(body["official_seeds"])
        self.assertEqual(body["my_seeds"], self.seeds)
        out = {t["abbreviation"] for t in body["teams"] if t["eliminated"]}
        self.assertTrue({"NYJ", "TEN", "ARI", "NYG"} <= out)
        self.assertFalse(out & set(load_postseason_fixture()["seeds"]["AFC"][:7]))

    def test_stage_endpoint_is_admin_and_demo_only(self) -> None:
        def post(name: str, stage: str = "field_set"):
            return self.client.post(
                "/api/demo/stage", json={"stage": stage}, headers=self.headers(name)
            ).status_code

        self.assertEqual(post("boss"), 404)
        with patch.object(settings, "is_demo_data", True):
            self.assertEqual(post("zoe"), 403)
            self.assertEqual(post("boss", "nope"), 422)
            self.assertEqual(post("boss"), 204)
            stages = self.client.get("/api/demo/stages", headers=self.headers("boss")).json()
        self.assertEqual([s["id"] for s in stages], list(STAGES))
        self.assertIsNotNone(self.get().json()["official_seeds"])

    def test_deleting_a_player_is_covered_by_the_cascade(self) -> None:
        fk = next(iter(PostseasonEntry.__table__.c.user_id.foreign_keys))  # type: ignore[attr-defined]
        self.assertEqual(fk.ondelete, "CASCADE")


class _FixedRound:
    """The stored season again, with the fixture's own event ids."""

    def __init__(self, session: Session, season: int) -> None:
        from app.demo.anchor import load_demo_anchor, offset_from_anchor

        anchor = load_demo_anchor(session)
        assert anchor is not None
        self._source = Demo2025Source(offset_from_anchor(anchor))

    def fetch_postseason_round(self, season, round_):
        return self._source.fetch_postseason_round(season, round_)

    def fetch_standings(self, season):
        return self._source.fetch_standings(season)


class EspnShapeTests(unittest.TestCase):
    def test_placeholder_game(self) -> None:
        payload = json.loads("""{"events": [{"id": "401872910", "competitions": [{
            "date": "2027-01-16T05:00Z", "timeValid": false,
            "status": {"type": {"name": "STATUS_SCHEDULED", "state": "pre"}},
            "competitors": [{"homeAway": "home", "score": "0", "team": {"id": "-1"}},
                            {"homeAway": "away", "score": "0", "team": {"id": "-2"}}]}]}]}""")
        (item,) = normalize_postseason(payload, 2026, 1)
        self.assertFalse(item.time_known)
        self.assertEqual(item.game.kickoff_at, datetime(2027, 1, 16, 5, tzinfo=UTC))
        self.assertEqual(item.game.home.espn_team_id, "-1")

    def test_standings(self) -> None:
        def entry(team, wins, losses, seed, clincher=None):
            stats = [
                {"name": "wins", "value": float(wins)},
                {"name": "losses", "value": float(losses)},
                {"name": "ties", "value": 0.0},
                {"name": "playoffSeed", "value": float(seed)},
            ]
            if clincher:
                stats.append({"name": "clincher", "displayValue": clincher})
            return {"team": {"id": team}, "stats": stats}

        division = {"standings": {"entries": [
            entry("2", 13, 2, 1, "z"), entry("17", 8, 7, 7), entry("15", 1, 14, 16, "e"),
            entry("7", 14, 3, 1, "*"), {"team": {"id": "9"}, "stats": []},
        ]}}  # fmt: skip
        rows = {
            r.espn_team_id: r for r in normalize_standings({"children": [{"children": [division]}]})
        }
        self.assertEqual(set(rows), {"2", "17", "15", "7"})
        self.assertEqual((rows["2"].wins, rows["2"].losses, rows["2"].seed), (13, 2, 1))
        self.assertTrue(rows["2"].clinched_division and rows["7"].clinched_division)
        self.assertTrue(rows["15"].eliminated)
        self.assertFalse(rows["17"].eliminated or rows["17"].clinched_division)

    def test_garbage_never_raises(self) -> None:
        for junk in (None, [], {"events": 3}, {"events": [None, {}]}, {"children": [1, {}]}):
            normalize_postseason(junk, 2026, 1)
            self.assertEqual(normalize_standings(junk), [])
