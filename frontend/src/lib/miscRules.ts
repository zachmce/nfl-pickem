/**
 * How the server understood a misc pick, and what it found after the game. Only
 * the Rust backend has this: it says so with `misc_rules` in GET /api/config.
 */
import { api } from "./api";
import { getConfig } from "./config";

export interface MiscReading {
  /** working: not read yet. manual: cannot be checked, an admin decides. */
  state: "working" | "ready" | "manual";
  /** What will be checked, or why it cannot be. */
  reading?: string;
  /** Which reading this is; sent back when the player confirms it. */
  revision?: string;
  confirmed?: boolean;
}

export interface AdminMiscRule extends MiscReading {
  user_id: number;
  /** null: not checked yet. */
  verdict: "hit" | "miss" | "manual" | null;
  evidence: string[];
}

export async function miscRulesEnabled(): Promise<boolean> {
  return (await getConfig()).misc_rules === true;
}

/** The caller's own misc pick of a week, or null without one. */
export function getMiscReading(season: number, week: number): Promise<MiscReading | null> {
  return api<MiscReading | null>(`/api/picks/misc-rule?season=${season}&week=${week}`);
}

export function confirmMiscReading(
  season: number,
  week: number,
  revision: string,
): Promise<MiscReading> {
  return api<MiscReading>("/api/picks/misc-rule/confirm", {
    method: "POST",
    body: JSON.stringify({ season, week, revision }),
  });
}

/** By user id. Empty when the server has none: grading works without them. */
export async function getMiscRules(
  season: number,
  week: number,
): Promise<Map<number, AdminMiscRule>> {
  try {
    if (!(await miscRulesEnabled())) return new Map();
    const rows = await api<AdminMiscRule[]>(`/api/admin/misc-rules?season=${season}&week=${week}`);
    return new Map(rows.map((r) => [r.user_id, r]));
  } catch {
    return new Map();
  }
}
