/** Pure math behind the Standings line chart (issue #446). */
import type { SeasonStandingRow } from "./results";

/** Running total after each week: index 0 is the start (0), index w is after week w. */
export function runningTotals(row: SeasonStandingRow, throughWeek: number): number[] {
  const totals = [0];
  for (let w = 1; w <= throughWeek; w++) {
    totals.push(totals[w - 1] + (row.weekly_scores[String(w)] ?? 0));
  }
  return totals;
}

/** Whole-number axis ticks: 0 included, the last at or above max, none below min. */
export function axisTicks(min: number, max: number): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(1, max);
  let step = 1;
  for (let i = 0; (hi - lo) / step > 6; i++) step *= i % 3 === 1 ? 2.5 : 2; // 1, 2, 5, 10, …
  const ticks: number[] = [];
  for (let t = Math.ceil(lo / step) || 0 /* not -0 */; t <= Math.ceil(hi / step); t++) ticks.push(t * step);
  return ticks;
}

export const SERIES_COLORS = 8;
const DASHES = [undefined, "7 4", "2 4"];

/**
 * Line style per player, assigned by name so it never changes with rank.
 * After 8 players the colors repeat with a dashed, then a dotted line.
 */
export function lineStyles(
  names: string[],
): Map<string, { color: string; dash: string | undefined }> {
  return new Map(
    [...names].sort().map((name, i) => [
      name,
      {
        color: `var(--series-${(i % SERIES_COLORS) + 1})`,
        dash: DASHES[Math.floor(i / SERIES_COLORS) % DASHES.length],
      },
    ]),
  );
}
