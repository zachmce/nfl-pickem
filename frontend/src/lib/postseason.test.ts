import { describe, expect, it } from "vitest";

import {
  buildBracket,
  canMove,
  EMPTY_PICKS,
  exactSeeds,
  moveSeed,
  pickDivisionWinner,
  pickWinner,
  type PostseasonTeam,
  prunePicks,
  seedCall,
  type Seeds,
  toggleWildCard,
} from "./postseason";

// Same cases as backend/tests/test_postseason_bracket.py: ids show the seed.
const SEEDS: Seeds = {
  AFC: [1, 2, 3, 4, 5, 6, 7],
  NFC: [11, 12, 13, 14, 15, 16, 17],
};
const FULL = {
  1: [7, 3, 5, 12, 13, 14],
  2: [1, 3, 11, 12],
  3: [1, 12],
  4: [12],
};
const afc = (picks: typeof EMPTY_PICKS, round: number, seeds = SEEDS) =>
  buildBracket(seeds, picks)
    .filter((g) => g.round === round && g.conference === "AFC")
    .map((g) => [g.home, g.away]);

describe("buildBracket", () => {
  it("reseeds: the 1 seed hosts the lowest seed left", () => {
    expect(afc(EMPTY_PICKS, 1)).toEqual([[2, 7], [3, 6], [4, 5]]);
    expect(afc({ ...EMPTY_PICKS, 1: [7, 3, 5] }, 2)).toEqual([[1, 7], [3, 5]]);
    expect(afc({ ...EMPTY_PICKS, 1: [2, 6, 4] }, 2)).toEqual([[1, 6], [2, 4]]);
  });

  it("gives the higher seed the conference championship", () => {
    expect(afc({ ...EMPTY_PICKS, 1: [7, 3, 5], 2: [7, 5] }, 3)).toEqual([[5, 7]]);
  });

  it("waits for every winner, and for all seven seeds", () => {
    expect(afc({ ...EMPTY_PICKS, 1: [7, 3] }, 2)).toEqual([[1, null], [null, null]]);
    const open = { ...SEEDS, AFC: [1, 2, 3, 4, 5, 6, null] };
    expect(afc(FULL, 1, open)).toEqual([[null, null], [null, null], [null, null]]);
  });

  it("fills all 13 games", () => {
    const games = buildBracket(SEEDS, FULL);
    expect(games).toHaveLength(13);
    expect(games.every((g) => g.winner !== null)).toBe(true);
  });
});

describe("prunePicks", () => {
  it("leaves a valid bracket alone", () => {
    expect(prunePicks(SEEDS, FULL)).toEqual(FULL);
  });

  it("keeps later rounds while one game needs a new pick", () => {
    const real = { ...SEEDS, AFC: [1, 5, 3, 4, 2, 6, 7] };
    const kept = prunePicks(real, FULL);
    expect(kept[1].filter((t) => t < 10)).toEqual([3]);
    expect(kept[2].filter((t) => t < 10)).toEqual([1, 3]);
    expect(kept[4]).toEqual([12]);
  });

  it("drops a team that missed the playoffs", () => {
    const kept = prunePicks({ ...SEEDS, AFC: [1, 2, 8, 4, 5, 6, 7] }, FULL);
    expect(Object.values(kept).flat()).not.toContain(3);
  });

  it("switching a winner removes the loser from every later round", () => {
    const game = buildBracket(SEEDS, FULL).find((g) => g.home === 12 && g.round === 1);
    const next = pickWinner(SEEDS, FULL, game!, 17);
    expect(Object.values(next).flat()).not.toContain(12);
    expect(next[1]).toContain(17);
  });
});

describe("clearing a pick", () => {
  const afcWildCard = (picks: typeof FULL) =>
    buildBracket(SEEDS, picks).find((g) => g.home === 2)!;

  it("clears one game, and picking the same team again restores the rest", () => {
    const cleared = pickWinner(SEEDS, FULL, afcWildCard(FULL), 7);
    expect(cleared[1]).not.toContain(7);
    const games = buildBracket(SEEDS, cleared);
    expect(games.find((g) => g.home === 2)?.winner).toBeNull();
    // Rounds after it wait (AFC divisional and championship, Super Bowl).
    expect(games.filter((g) => g.winner !== null)).toHaveLength(8);
    const again = pickWinner(SEEDS, cleared, afcWildCard(cleared), 7);
    expect(buildBracket(SEEDS, again)).toEqual(buildBracket(SEEDS, FULL));
  });

  it("clears the champion only", () => {
    const final = buildBracket(SEEDS, FULL).at(-1)!;
    expect(pickWinner(SEEDS, FULL, final, 12)).toEqual({ ...FULL, 4: [] });
  });
});

describe("seed editing", () => {
  const team = (id: number, division: string) =>
    [id, { id, division } as PostseasonTeam] as const;
  const teams = new Map([
    team(1, "East"), team(2, "North"), team(3, "South"), team(4, "West"), team(5, "North"),
  ]);

  it("swaps a wild card with the division winner it replaces", () => {
    expect(pickDivisionWinner([1, 2, 3, 4, 5, null, null], 5, teams)).toEqual([
      1, 5, 3, 4, 2, null, null,
    ]);
    expect(pickDivisionWinner([1, null, null, null, null, null, null], 5, teams)).toEqual(
      [1, 5, null, null, null, null, null],
    );
  });

  it("clears a division when its winner is picked again", () => {
    expect(pickDivisionWinner([1, 2, 3, 4, 5, null, null], 2, teams)).toEqual([
      1, null, 3, 4, 5, null, null,
    ]);
  });

  it("adds and removes wild cards in slots 5 to 7 only", () => {
    const one = toggleWildCard([1, 2, 3, null, null, null, null], 5);
    expect(one).toEqual([1, 2, 3, null, 5, null, null]);
    expect(toggleWildCard(one, 5)).toEqual([1, 2, 3, null, null, null, null]);
  });

  it("never moves a wild card above a division winner", () => {
    expect(canMove(3, 1)).toBe(false);
    expect(canMove(4, -1)).toBe(false);
    expect(moveSeed([1, 2, 3, 4, 5, 6, 7], 0, 1)).toEqual([2, 1, 3, 4, 5, 6, 7]);
  });

  it("tells exact calls from right team, wrong seed", () => {
    const mine: Seeds = { ...SEEDS, AFC: [2, 1, 3, 4, 5, 6, 9] };
    expect([0, 2, 6].map((i) => seedCall(mine, SEEDS, "AFC", i))).toEqual([
      "in", "exact", "missed",
    ]);
    expect(exactSeeds(mine, SEEDS)).toBe(11);
  });
});
