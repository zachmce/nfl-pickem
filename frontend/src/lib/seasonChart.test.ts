import { describe, it, expect } from "vitest";

import type { SeasonStandingRow } from "./results";
import { axisTicks, lineStyles, runningTotals } from "./seasonChart";

const row = (weekly_scores: Record<string, number>): SeasonStandingRow => ({
  display_name: "A",
  season_total: 0,
  weekly_scores,
  discord_id: null,
  discord_avatar_hash: null,
});

describe("runningTotals", () => {
  it("goes down on a -1 week and stays flat on a missed week", () => {
    expect(runningTotals(row({ "1": 3, "2": -1, "4": 2 }), 4)).toEqual([0, 3, 2, 2, 4]);
  });
});

describe("axisTicks", () => {
  it.each([
    [0, 0, [0, 1]],
    [-1, 4, [-1, 0, 1, 2, 3, 4]],
    [-1, 50, [0, 10, 20, 30, 40, 50]],
    [0, 23, [0, 5, 10, 15, 20, 25]],
  ])("covers %i..%i", (min, max, ticks) => {
    expect(axisTicks(min, max)).toEqual(ticks);
  });
});

describe("lineStyles", () => {
  it("ignores the row order and stays unique past 8 players", () => {
    const names = Array.from({ length: 20 }, (_, i) => `p${i}`);
    const styles = lineStyles(names);
    expect(lineStyles([...names].reverse())).toEqual(styles);
    expect(new Set([...styles.values()].map((s) => `${s.color}${s.dash}`)).size).toBe(20);
  });
});
