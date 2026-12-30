/**
 * Typed admin user-management API layer for the Admin (player-management) page.
 *
 * Mirrors the small, one-function-per-endpoint style of lib/picks.ts: every call
 * routes through the CSRF-aware `api<T>()` wrapper (credentials:include +
 * X-CSRF-Token on unsafe methods) — never a raw fetch. The acting admin is
 * resolved server-side from the session, so these calls carry NO caller/actor
 * field; the target is the path param only (no IDOR surface).
 *
 * Wire shapes mirror the backend exactly (see backend/app/schemas/admin.py and
 * backend/app/api/admin.py). The four POST mutations and the list element are all
 * `AdminUserRead`; DELETE returns 204 (void). Note that the list endpoint wraps
 * its rows in an envelope `{ users: AdminUserRead[] }` (AdminUserListResponse) —
 * it is NOT a bare array, unlike /api/picks — so listUsers() unwraps `.users`.
 *
 * 4xx error envelope: the backend emits `{ error: { code, message, reason } }`
 * (last_admin / cannot_act_on_self / user_not_found / already_* / not_admin).
 * api() already unwraps that into `ApiError.message`, so callers just surface
 * `err.message`. Do NOT modify lib/api.ts and do NOT add a new dependency.
 */
import { api } from "./api";
import type { PickRead, PickResult, PickType } from "./picks";

/**
 * One user as seen by an admin (mirrors backend AdminUserRead field-for-field).
 * `created_at` is an ISO datetime serialized as a string on the wire;
 * `discord_id` is a STRING snowflake (a 64-bit id loses precision as a JSON
 * number) or null for web-origin accounts (non-null => Discord origin).
 */
export interface AdminUser {
  id: number;
  display_name: string;
  discord_id: string | null;
  /**
   * Discord avatar hash (mirrors backend AdminUserRead). Null for web-origin /
   * seeded accounts or Discord users without a custom avatar; the `<Avatar>`
   * component builds the CDN URL from this + `discord_id`, else initials.
   */
  discord_avatar_hash: string | null;
  is_admin: boolean;
  is_active: boolean;
  /**
   * The bootstrap break-glass admin. When true, its Deactivate / Revoke admin /
   * Delete controls are disabled in the UI to mirror the server-side "protected"
   * guard (grant / reactivate stay allowed).
   */
  is_protected: boolean;
  created_at: string;
  pick_count: number;
  /** Used their one early bracket post to Discord this season. */
  bracket_shared: boolean;
}

/** List every user (admin only). Unwraps the `{ users: [...] }` envelope. */
export function listUsers(): Promise<AdminUser[]> {
  return api<{ users: AdminUser[] }>("/api/admin/users").then((r) => r.users);
}

/** Deactivate another user; returns the updated target. */
export function deactivateUser(id: number): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${id}/deactivate`, { method: "POST" });
}

/** Reactivate a deactivated user; returns the updated target. */
export function reactivateUser(id: number): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${id}/reactivate`, { method: "POST" });
}

/** Grant admin to a user; returns the updated target. */
export function grantAdmin(id: number): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${id}/grant-admin`, { method: "POST" });
}

/** Revoke admin from another user; returns the updated target. */
export function revokeAdmin(id: number): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${id}/revoke-admin`, { method: "POST" });
}

/** Let a user post their bracket to Discord once more; returns the updated target. */
export function resetBracketShare(id: number): Promise<AdminUser> {
  return api<AdminUser>(`/api/admin/users/${id}/reset-bracket-share`, {
    method: "POST",
  });
}

/** Delete another user (their picks cascade). Backend returns 204 -> void. */
export function deleteUser(id: number): Promise<void> {
  return api<void>(`/api/admin/users/${id}`, { method: "DELETE" });
}

// --------------------------------------------------------------------------- //
// Admin pick-override API (QT-1, backend/app/api/admin.py routes 177-238)
//
// Lets an admin read/set/clear ANY user's pick for a {season, week} — past or
// upcoming — bypassing the pick window/lock but KEEPING roster integrity (the
// backend still rejects duplicate base types / contradictions / >1 mortal lock /
// ineligible types). Acting on another user is the whole point (off-window
// convenience for a small group): the caller is the SESSION admin and the target
// is the path {user_id} — there is NO caller/actor field on the wire, so this
// introduces no IDOR surface; the routes are require_admin-gated server-side.
//
// season/week are QUERY params on every call (never body), mirroring the
// user-facing picks DELETE shape in lib/picks.ts. The 4xx envelope (409
// roster-conflict / 422 eligibility / 404 not-found) is already unwrapped into
// ApiError.message by api(), so callers just surface `err.message` inline.
//
// Wire types (PickType, PickRead) are reused from lib/picks.ts — PickRead is
// field-identical to backend schemas/picks.py PickRead — so the read contract
// lives in exactly one place. Do NOT redefine PickRead here.
// --------------------------------------------------------------------------- //

/**
 * Body for an admin set/add/change of one slot (mirrors backend
 * AdminPickSetRequest; ConfigDict extra="forbid" — send ONLY these three keys).
 * The slot's {season, week} are query params, not body fields.
 */
export interface AdminPickSet {
  game_id: number;
  pick_type: PickType;
  is_mortal_lock: boolean;
  /**
   * The free-text prediction on a RETROACTIVE admin create of a MISC pick
   * (mirrors backend AdminPickSetRequest.misc_text). Send ONLY when creating a
   * MISC pick; OMIT it otherwise (extra="forbid" tolerates an absent key, but a
   * non-MISC pick must never carry text).
   */
  misc_text?: string | null;
}

/**
 * List the TARGET user's roster for a {season, week} (admin only).
 * GET /api/admin/users/{userId}/picks?season&week — the response is a BARE
 * PickRead[] (response_model=list[PickRead]), NOT an envelope unlike listUsers().
 */
export function getUserPicks(
  userId: number,
  season: number,
  week: number,
): Promise<PickRead[]> {
  return api<PickRead[]>(
    `/api/admin/users/${userId}/picks?season=${season}&week=${week}`,
  );
}

/**
 * Set/add/change the TARGET user's slot (window/lock bypassed, roster kept).
 * PUT /api/admin/users/{userId}/picks?season&week with a JSON body of ONLY
 * {game_id, pick_type, is_mortal_lock}. Returns the single updated PickRead.
 * X-CSRF-Token + Content-Type are attached by api() on the unsafe method.
 */
export function setUserPick(
  userId: number,
  season: number,
  week: number,
  body: AdminPickSet,
): Promise<PickRead> {
  return api<PickRead>(
    `/api/admin/users/${userId}/picks?season=${season}&week=${week}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/**
 * Clear the TARGET user's {pick_type, lock} slot (window/lock bypassed).
 * DELETE /api/admin/users/{userId}/picks with season, week, pick_type, and
 * is_mortal_lock ALL as query params (mirrors clearPick in lib/picks.ts;
 * is_mortal_lock serializes as the literal true/false). Backend returns 204 ->
 * api() yields undefined -> void.
 */
export function clearUserPick(
  userId: number,
  season: number,
  week: number,
  slot: { pick_type: PickType; is_mortal_lock: boolean },
): Promise<void> {
  const query =
    `season=${season}&week=${week}` +
    `&pick_type=${slot.pick_type}&is_mortal_lock=${slot.is_mortal_lock}`;
  return api<void>(`/api/admin/users/${userId}/picks?${query}`, {
    method: "DELETE",
  });
}

/**
 * Body for an admin grade of a user's MISC pick (mirrors backend
 * AdminMiscGradeRequest; ConfigDict extra="forbid"). `result` MUST be WIN or
 * LOSS: grading must DECIDE the pick, so PENDING is rejected server-side
 * (`misc_grade_must_decide`) — the UI must never submit PENDING. `points` is a
 * plain admin-decided int and MAY be negative (no schema constraint).
 */
export interface AdminMiscGrade {
  result: PickResult;
  points: number;
}

/**
 * Grade the TARGET user's MISC pick correct/incorrect + set points.
 * PUT /api/admin/users/{userId}/picks/misc-grade?season&week with a JSON body of
 * {result, points}. Returns the updated PickRead (the graded pick). The grade is
 * authoritative for MISC (the recompute-on-read scoring engine passes the stored
 * result/points through verbatim), so the points appear on Weekly/Standings on
 * the next read. X-CSRF-Token + Content-Type are attached by api() on the PUT.
 */
export function gradeMisc(
  userId: number,
  season: number,
  week: number,
  body: AdminMiscGrade,
): Promise<PickRead> {
  return api<PickRead>(
    `/api/admin/users/${userId}/picks/misc-grade?season=${season}&week=${week}`,
    { method: "PUT", body: JSON.stringify(body) },
  );
}

/** One MISC pick in the weekly grading panel (mirrors backend AdminMiscPickRow). */
export interface AdminMiscPickRow {
  user_id: number;
  display_name: string;
  game_id: number;
  misc_text: string | null;
  result: PickResult;
  points: number;
  away_abbr: string;
  home_abbr: string;
  game_status: "SCHEDULED" | "IN_PROGRESS" | "FINAL";
  away_score: number | null;
  home_score: number | null;
}

/** The week's MISC picks; `season`/`week` echo the week the server used. */
export interface AdminMiscPicks {
  season: number;
  week: number;
  picks: AdminMiscPickRow[];
}

/**
 * Every MISC pick for a week (#319). With no week, the server picks the most
 * recent complete week and echoes it back.
 */
export function getWeekMiscPicks(
  week?: { season: number; week: number },
): Promise<AdminMiscPicks> {
  const query = week ? `?season=${week.season}&week=${week.week}` : "";
  return api<AdminMiscPicks>(`/api/admin/misc-picks${query}`);
}

/** Matchup, score and status of a MISC pick's game, for grading context. */
export function gameLabel(row: AdminMiscPickRow): string {
  const matchup = `${row.away_abbr} @ ${row.home_abbr}`;
  if (row.game_status === "SCHEDULED") return `${matchup} · not started`;
  const score =
    row.away_score !== null && row.home_score !== null
      ? ` ${row.away_score}–${row.home_score}`
      : "";
  return `${matchup}${score} · ${row.game_status === "FINAL" ? "final" : "in progress"}`;
}

/** How many of the week's MISC picks are graded / still PENDING. */
export function gradeCounts(rows: AdminMiscPickRow[]): { graded: number; ungraded: number } {
  const graded = rows.filter((r) => r.result !== "PENDING").length;
  return { graded, ungraded: rows.length - graded };
}

// --------------------------------------------------------------------------- //
// Admin worker-trigger API (QT-3 — frontend half of the live-ingest-worker thread)
//
// Two admin-only POSTs that DISPATCH a Celery background task and return
// immediately with HTTP 202 + a task_id. The 202 means the work was
// *accepted/queued*, NOT that ingest/freeze has completed — there is no
// status/progress endpoint, so callers must render the task_id as a
// background-dispatch confirmation (never as a done state).
//
// Both route through the CSRF-aware api<T>() (X-CSRF-Token attached on the unsafe
// POST) — never a raw fetch — and carry NO actor field (the admin is resolved
// server-side from the session; routes are require_admin-gated: 401 anon /
// 403 non-admin). The 4xx/403 envelope is already unwrapped into ApiError.message
// by api(), so callers just surface `err.message`. Wire shapes mirror the frozen
// backend 202 bodies (backend/app/api/admin.py ingest-season / freeze-week)
// field-for-field. Do NOT modify lib/api.ts and do NOT add a new dependency.
// --------------------------------------------------------------------------- //

/**
 * The 202 body of POST /api/admin/ingest-season (mirrors the backend return
 * `{ task_id, season }` field-for-field). `task_id` is the dispatched Celery task
 * id — accepted/queued, NOT a completion signal.
 */
export interface IngestSeasonDispatch {
  task_id: string;
  season: number;
}

/**
 * The 202 body of POST /api/admin/freeze-week (mirrors the backend return
 * `{ task_id, season, week }` field-for-field). `task_id` is the dispatched
 * Celery task id — accepted/queued, NOT a completion signal.
 */
export interface FreezeWeekDispatch {
  task_id: string;
  season: number;
  week: number;
}

/**
 * Dispatch a season-ingest background task (admin only). POSTs JSON `{ season }`
 * and resolves the 202 `{ task_id, season }` — the work is queued, not done.
 * Rejects with ApiError (carrying .status + .message) on 4xx/403.
 */
export function ingestSeason(season: number): Promise<IngestSeasonDispatch> {
  return api<IngestSeasonDispatch>("/api/admin/ingest-season", {
    method: "POST",
    body: JSON.stringify({ season }),
  });
}

/**
 * Dispatch a week-line-freeze background task (admin only). POSTs JSON
 * `{ season, week }` and resolves the 202 `{ task_id, season, week }` — the work
 * is queued, not done. Rejects with ApiError (.status + .message) on 4xx/403.
 */
export function freezeWeek(
  season: number,
  week: number,
): Promise<FreezeWeekDispatch> {
  return api<FreezeWeekDispatch>("/api/admin/freeze-week", {
    method: "POST",
    body: JSON.stringify({ season, week }),
  });
}

// --------------------------------------------------------------------------- //
// Bot personality API (260627-xbb)
//
// GET/POST /api/admin/bot-personality read/set the app-wide LLM chat voice. Both
// route through the CSRF-aware api<T>() (X-CSRF-Token attached on the unsafe POST)
// — never a raw fetch — and carry NO actor field (the admin is resolved
// server-side; routes are require_admin-gated: 401 anon / 403 non-admin / 409 on
// an unknown id). Wire shape mirrors the backend BotPersonalityRead field-for-field.
// --------------------------------------------------------------------------- //

/**
 * The active bot personality id + the selectable ids (mirrors backend
 * BotPersonalityRead field-for-field). `active_id` is always one of
 * `available_ids`; the backend lists the safe default (sarcastic) first.
 */
export interface BotPersonality {
  active_id: string;
  available_ids: string[];
}

/** Read the active bot personality + the list of selectable ids (admin only). */
export function getBotPersonality(): Promise<BotPersonality> {
  return api<BotPersonality>("/api/admin/bot-personality");
}

/**
 * Set the active bot personality id; returns the server-truth BotPersonality
 * (active_id + available_ids). Rejects with ApiError (carrying .status +
 * .message) on 4xx — notably 409 (`unknown_personality`) for an unknown id.
 */
export function setBotPersonality(id: string): Promise<BotPersonality> {
  return api<BotPersonality>("/api/admin/bot-personality", {
    method: "POST",
    body: JSON.stringify({ personality_id: id }),
  });
}

// --------------------------------------------------------------------------- //
// The bot's channel transcript (issues #248 item 15, #252). Mirrors backend
// BotTranscriptEntry: every field but tools/rounds may be absent on an entry.
// --------------------------------------------------------------------------- //

export interface BotAnswerToolCall {
  name: string;
  args: Record<string, unknown>;
  outcome: string;
  note?: string | null;
}

export interface BotTranscriptEntry {
  at: string | null;
  kind: string | null;
  channel: string | null;
  author: string | null;
  addressed_by: string | null;
  decision: string | null;
  question: string | null;
  content: string | null;
  intent: string | null;
  classifier: Record<string, unknown> | null;
  path: string | null;
  tools: BotAnswerToolCall[];
  rounds: number;
  fallback: string | null;
  history_turns: number | null;
  latency_ms: number | null;
  vendor: string | null;
  model: string | null;
  llm?: Record<string, BotLlmUsage> | null;
  answer: string | null;
}

/** One call kind's usage, with the models the API answered with (issue #354). */
export interface BotLlmUsage {
  calls: number;
  models: string[];
  prompt: number;
  completion: number;
  cached: number;
}

/** The models that answered, per call kind, and the summed prompt/completion usage. */
export function formatLlm(llm: Record<string, BotLlmUsage>): string {
  let prompt = 0;
  let completion = 0;
  const kinds = Object.entries(llm).map(([kind, u]) => {
    prompt += u.prompt;
    completion += u.completion;
    const count = u.calls > 1 ? ` ×${u.calls}` : "";
    return `${kind} ${u.models.join("/") || "unknown model"}${count}`;
  });
  return `${kinds.join(" · ")} · ${prompt} in / ${completion} out`;
}

/** `available` is false when the server cannot reach the transcript store. */
export interface BotTranscript {
  available: boolean;
  entries: BotTranscriptEntry[];
}

/** The newest transcript entries first (admin only). */
export function listBotTranscript(limit = 500): Promise<BotTranscript> {
  return api<BotTranscript>(`/api/admin/bot-transcript?limit=${limit}`);
}

/** The export URL for a window; a blank bound is open-ended. Local input -> UTC ISO. */
export function transcriptExportUrl(since: string, until: string): string {
  const params = new URLSearchParams();
  if (since) params.set("since", new Date(since).toISOString());
  if (until) params.set("until", new Date(until).toISOString());
  const query = params.toString();
  return `/api/admin/bot-transcript/export${query ? `?${query}` : ""}`;
}

export type EntryView = "all" | "answered" | "skipped" | "posts";
export type FallbackFilter = "all" | "fallback" | "clean";

function viewOf(e: BotTranscriptEntry): EntryView {
  if (e.kind === "bot_post" || e.kind === "other_bot") return "posts";
  return e.decision === "answered" ? "answered" : "skipped";
}

/** Filter entries client-side; an empty tool or intent matches every entry. */
export function filterEntries(
  entries: BotTranscriptEntry[],
  view: EntryView,
  tool: string,
  intent: string,
  fallback: FallbackFilter,
): BotTranscriptEntry[] {
  return entries.filter(
    (e) =>
      (view === "all" || viewOf(e) === view) &&
      (tool === "" || e.tools.some((t) => t.name === tool)) &&
      (intent === "" || e.intent === intent) &&
      (fallback === "all" || (fallback === "fallback") === !!e.fallback),
  );
}
