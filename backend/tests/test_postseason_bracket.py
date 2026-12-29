"""Pure bracket rules: reseeding, pruning and scoring (no DB)."""

import unittest

from app.services.postseason_bracket import (
    ActualGame,
    build_bracket,
    prune_picks,
    score_bracket,
)

# AFC teams are 1-7 and NFC teams 11-17, so a team id shows its seed.
SEEDS = {"AFC": [1, 2, 3, 4, 5, 6, 7], "NFC": [11, 12, 13, 14, 15, 16, 17]}
FULL = {1: [7, 3, 5, 12, 13, 14], 2: [1, 3, 11, 12], 3: [1, 12], 4: [12]}


def pairs(games, round_, conference):
    return [(g.home, g.away) for g in games if (g.round, g.conference) == (round_, conference)]


class MatchupTests(unittest.TestCase):
    def test_wild_card_matchups_and_bye(self):
        self.assertEqual(pairs(build_bracket(SEEDS, {}), 1, "AFC"), [(2, 7), (3, 6), (4, 5)])

    def test_one_seed_hosts_the_lowest_seed_left(self):
        games = build_bracket(SEEDS, {1: [7, 3, 5]})
        self.assertEqual(pairs(games, 2, "AFC"), [(1, 7), (3, 5)])
        games = build_bracket(SEEDS, {1: [2, 6, 4]})
        self.assertEqual(pairs(games, 2, "AFC"), [(1, 6), (2, 4)])

    def test_higher_seed_hosts_the_conference_championship(self):
        games = build_bracket(SEEDS, {1: [7, 3, 5], 2: [7, 5]})
        self.assertEqual(pairs(games, 3, "AFC"), [(5, 7)])

    def test_next_round_waits_for_every_winner(self):
        games = build_bracket(SEEDS, {1: [7, 3]})
        self.assertEqual(pairs(games, 2, "AFC"), [(1, None), (None, None)])

    def test_incomplete_seeds_open_no_games(self):
        games = build_bracket({**SEEDS, "AFC": [1, 2, 3, 4, 5, 6, None]}, FULL)
        self.assertFalse(any(g.ready for g in games if g.conference == "AFC"))
        self.assertTrue(all(g.ready for g in games if g.conference == "NFC"))

    def test_full_bracket_has_thirteen_picked_games(self):
        games = build_bracket(SEEDS, FULL)
        self.assertEqual(len(games), 13)
        self.assertTrue(all(g.winner is not None for g in games))


class PruneTests(unittest.TestCase):
    def test_valid_bracket_is_unchanged(self):
        self.assertEqual(prune_picks(SEEDS, FULL), {r: sorted(t) for r, t in FULL.items()})

    def test_loser_is_removed_from_later_rounds(self):
        kept = prune_picks(SEEDS, {**FULL, 1: [7, 6, 5, 12, 13, 14]})
        self.assertNotIn(3, kept[2])
        self.assertIn(1, kept[2])

    def test_loser_is_removed_from_every_later_round(self):
        kept = prune_picks(SEEDS, {**FULL, 1: [7, 3, 5, 17, 13, 14]})
        self.assertFalse(any(12 in teams for teams in kept.values()))

    def test_game_needing_a_new_pick_keeps_later_rounds(self):
        # The real seeds pair 7 and 5, which the player had winning separate games.
        real = {**SEEDS, "AFC": [1, 5, 3, 4, 2, 6, 7]}
        kept = prune_picks(real, FULL)
        self.assertEqual([t for t in kept[1] if t < 10], [3])
        self.assertEqual([t for t in kept[2] if t < 10], [1, 3])
        self.assertEqual(kept[4], [12])

    def test_team_that_missed_the_playoffs_is_dropped(self):
        real = {**SEEDS, "AFC": [1, 2, 8, 4, 5, 6, 7]}
        kept = prune_picks(real, FULL)
        self.assertFalse(any(3 in teams for teams in kept.values()))


class ScoringTests(unittest.TestCase):
    actual = [
        *(ActualGame(1, h, a, h) for h, a in ((2, 7), (3, 6), (4, 5))),
        *(ActualGame(1, h, a, h) for h, a in ((12, 17), (13, 16), (14, 15))),
        ActualGame(2, 1, 4, 1),
        ActualGame(2, 2, 3, 3),
        ActualGame(2, 11, 14, 11),
        ActualGame(2, 12, 13, 12),
        ActualGame(3, 1, 3, 1),
        ActualGame(3, 11, 12, 12),
        ActualGame(4, 1, 12, 12),
    ]

    def test_perfect_bracket_is_thirty(self):
        picks = {1: [2, 3, 4, 12, 13, 14], 2: [1, 3, 11, 12], 3: [1, 12], 4: [12]}
        score = score_bracket(build_bracket(SEEDS, picks), self.actual)
        self.assertEqual(score.points, {1: 6, 2: 8, 3: 8, 4: 8})
        self.assertEqual((score.total, score.best_possible), (30, 30))

    def test_right_team_wrong_opponent_is_half(self):
        # AFC: 1 beats 7 (really 4), 3 beats 5 (really 2): right teams, wrong games.
        score = score_bracket(build_bracket(SEEDS, FULL), self.actual)
        self.assertEqual(score.points, {1: 4, 2: 6, 3: 8, 4: 8})

    def test_conference_half_and_champion_always_full(self):
        picks = {1: [2, 3, 4, 12, 13, 14], 2: [1, 2, 11, 13], 3: [1, 11], 4: [1]}
        actual = [*self.actual[:-1], ActualGame(4, 1, 12, 1)]
        score = score_bracket(build_bracket(SEEDS, picks), actual)
        # 1 over 2 (really over 3) is half of 4; 1 over 11 (really over 12) is still 8.
        self.assertEqual((score.points[3], score.points[4]), (2, 8))

    def test_nothing_played_yet(self):
        score = score_bracket(build_bracket(SEEDS, FULL), [ActualGame(1, 2, 7)])
        self.assertEqual((score.total, score.best_possible), (0, 30))
        self.assertTrue(score.champion_alive)

    def test_eliminated_team_ends_its_later_picks(self):
        score = score_bracket(build_bracket(SEEDS, FULL), [ActualGame(1, 12, 17, 17)])
        # 12 was picked in all four rounds: 1 + 2 + 4 + 8 are gone. 1 and 11 keep theirs.
        self.assertEqual(score.best_possible, 15)
        self.assertFalse(score.champion_alive)
