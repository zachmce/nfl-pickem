/**
 * My Picks page — the first real interactive screen.
 *
 * Renders as the index route INSIDE AppShell (which is inside RequireAuth), so
 * this is CONTENT ONLY: no shell, header, nav, or auth guard. A logged-in user
 * views and sets/edits their weekly picks for the current week:
 *   - a compact roster tracker (4 base slots, mortal lock, misc),
 *   - one card per game showing only that game's ELIGIBLE bet options,
 *   - per-pick autosave with the 3 guardrails (enforced in useMyPicks),
 *   - window/per-game-locked read-only states, and inline 4xx errors.
 *
 * Picks can be SET, CHANGED, AND CLEARED (un-picked): each control exposes a
 * "Clear" affordance — wired to clear() — shown only when that slot is filled on
 * this game AND the slot is editable (window open + game not locked). The mortal
 * lock can now be removed, not just changed. Clearing is pessimistic (the slot
 * empties only after the server confirms via DELETE /api/picks).
 */
import { useState } from "react";

import {
  errorKey,
  slotKey,
  type GameStatus,
  type PickItem,
  type PickType,
  type SlateGame,
} from "../lib/picks";
import type { WindowState } from "../lib/currentWeek";
import { formatLocalDateTime } from "../lib/datetime";
import { ERROR_MY_PICKS, LOADING_MY_PICKS } from "../lib/strings";
import { teamLogoUrl } from "../lib/teamLogos";
import MiscReadingNote from "../components/MiscReadingNote";
import { useMyPicks, type PicksBySlot } from "./useMyPicks";

/**
 * Small decorative team logo (Family-A color, derived from the abbreviation).
 * `alt=""` — purely cosmetic. On a 404 the single <img> hides itself so the row
 * layout never breaks. `dimmed` grayscales + dims it (used for the non-ridden
 * team on a team-cover pick); default is full color (neutral).
 */
function TeamLogo({
  abbreviation,
  size = 20,
  dimmed = false,
}: {
  abbreviation: string;
  size?: number;
  dimmed?: boolean;
}) {
  return (
    <img
      src={teamLogoUrl(abbreviation)}
      alt=""
      width={size}
      height={size}
      className={[
        "inline-block shrink-0 object-contain align-middle",
        dimmed ? "grayscale opacity-50" : "",
      ].join(" ")}
      style={{ width: size, height: size }}
      onError={(e) => {
        e.currentTarget.style.display = "none";
      }}
    />
  );
}

const PICK_TYPE_LABEL: Record<PickType, string> = {
  UNDERDOG_COVER: "Underdog",
  FAVORITE_COVER: "Favorite",
  OVER: "Over",
  UNDER: "Under",
  // MISC is its own non-base type (see the dedicated MISC card) — it never
  // appears as a per-game base button. The label exists only because the Record
  // is keyed by the widened PickType; no base-button loop reads it (those iterate
  // the explicit BASE_SLOTS array, which excludes MISC).
  MISC: "Misc",
};

/** Order the base slots appear in the roster tracker. MISC is intentionally
 * EXCLUDED — it is not a base bet: it has its own MiscPickCard and roster chip. */
const BASE_SLOTS: PickType[] = [
  "UNDERDOG_COVER",
  "FAVORITE_COVER",
  "OVER",
  "UNDER",
];

const WINDOW_BANNER: Record<Exclude<WindowState, "open">, string> = {
  not_yet_open: "This week's pick window hasn't opened yet — picks are read-only.",
  locked: "Picks are locked — games are underway.",
  closed: "This week is final.",
};

/** Resolve a team_id on a game to its abbreviation (or "—" if unknown). */
function abbrevFor(game: SlateGame, teamId: number | null): string {
  if (teamId === null) return "—";
  if (game.home_team.team_id === teamId) return game.home_team.abbreviation;
  if (game.away_team.team_id === teamId) return game.away_team.abbreviation;
  return "—";
}

/** A short human description of the persisted line for a game card header. */
function lineSummary(game: SlateGame): string {
  const parts: string[] = [];
  if (game.spread !== null && game.favorite_team_id !== null) {
    const fav = abbrevFor(game, game.favorite_team_id);
    const dog = abbrevFor(game, game.underdog_team_id);
    parts.push(`${fav} ${game.spread} over ${dog}`);
  }
  if (game.total !== null) {
    parts.push(`O/U ${game.total}`);
  }
  return parts.length ? parts.join(" · ") : "Line unavailable";
}

/** Which game (abbrevs) a filled slot is on, for the roster tracker. */
function slotGameLabel(
  picks: PicksBySlot,
  slate: SlateGame[],
  key: string,
): string | null {
  const pick = picks[key];
  if (!pick) return null;
  const game = slate.find((g) => g.game_id === pick.game_id);
  if (!game) return PICK_TYPE_LABEL[pick.pick_type];
  return `${game.away_team.abbreviation} @ ${game.home_team.abbreviation}`;
}

/**
 * The away/home abbreviations for a filled slot's resolved game, for rendering
 * static logos beside the roster-tracker label. Returns null when the slot is
 * empty OR the game can't be resolved on the slate — callers then stay text-only.
 */
function slotGameTeams(
  picks: PicksBySlot,
  slate: SlateGame[],
  key: string,
): { away: string; home: string } | null {
  const pick = picks[key];
  if (!pick) return null;
  const game = slate.find((g) => g.game_id === pick.game_id);
  if (!game) return null;
  return { away: game.away_team.abbreviation, home: game.home_team.abbreviation };
}

/**
 * The user's held picks whose `pick_type` is now INELIGIBLE on its game.
 *
 * INELIGIBLE-ONLY (side-flip / favorite-flip is deferred — there is no model
 * field for the picked side): a held pick is flagged iff its game is present on
 * the slate AND `game.eligibility[pick.pick_type] === false`. A pick whose game
 * is missing from the slate is NOT flagged. Returns one entry per affected pick
 * with the matchup label + human pick-type label for the notice copy.
 */
function ineligibleHeldPicks(
  picks: PicksBySlot,
  slate: SlateGame[],
): { matchup: string; typeLabel: string }[] {
  const out: { matchup: string; typeLabel: string }[] = [];
  for (const pick of Object.values(picks)) {
    const game = slate.find((g) => g.game_id === pick.game_id);
    if (!game) continue;
    if (game.eligibility[pick.pick_type] === false) {
      out.push({
        matchup: `${game.away_team.abbreviation} @ ${game.home_team.abbreviation}`,
        typeLabel: PICK_TYPE_LABEL[pick.pick_type],
      });
    }
  }
  return out;
}

export default function MyPicksPage() {
  const {
    status,
    currentWeek,
    slate,
    oddsFrozen,
    picks,
    editable,
    saving,
    slotError,
    select,
    clear,
  } = useMyPicks();

  if (status === "loading") {
    return (
      <div>
        <h1 className="text-2xl font-bold">My Picks</h1>
        <p className="mt-2 text-fg-muted">{LOADING_MY_PICKS}</p>
      </div>
    );
  }

  if (status === "error" || !currentWeek) {
    return (
      <div>
        <h1 className="text-2xl font-bold">My Picks</h1>
        <p className="mt-2 text-fg-muted">{ERROR_MY_PICKS}</p>
      </div>
    );
  }

  const windowState = currentWeek.window_state;

  // After the odds freeze, surface any held pick whose type is now ineligible on
  // its game so the user can re-pick before lock (INELIGIBLE-ONLY; gated on the
  // week-level freeze flag — no notice when the week isn't frozen).
  const rePickFlags = oddsFrozen ? ineligibleHeldPicks(picks, slate) : [];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">My Picks</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Week {currentWeek.week} · {currentWeek.season} season
        </p>
      </header>

      {!editable && windowState !== "open" && (
        <div className="rounded-md border border-warning-fg bg-warning-bg px-4 py-2 text-sm text-warning-fg">
          {WINDOW_BANNER[windowState]}
        </div>
      )}

      {rePickFlags.length > 0 && (
        <div className="rounded-md border border-warning-fg bg-warning-bg px-4 py-2 text-sm text-warning-fg">
          <p className="font-medium">
            The odds for this week have frozen and one or more of your picks is
            no longer eligible. You can re-pick before the week locks.
          </p>
          <ul className="mt-1 list-disc pl-5">
            {rePickFlags.map((f, i) => (
              <li key={`${f.matchup}-${f.typeLabel}-${i}`}>
                {f.typeLabel} on {f.matchup} is no longer eligible.
              </li>
            ))}
          </ul>
        </div>
      )}

      <RosterTracker picks={picks} slate={slate} />

      <MiscPickCard
        season={currentWeek.season}
        week={currentWeek.week}
        slate={slate}
        picks={picks}
        editable={editable}
        saving={saving}
        slotError={slotError}
        onSelect={select}
        onClear={clear}
      />

      {slate.length === 0 ? (
        <p className="text-fg-muted">No games are scheduled for this week.</p>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {slate.map((game) => (
            <GameCard
              key={game.game_id}
              game={game}
              picks={picks}
              editable={editable}
              saving={saving}
              slotError={slotError}
              onSelect={select}
              onClear={clear}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** Compact at-a-glance summary of the 6 slots (4 base, mortal lock, misc). */
function RosterTracker({
  picks,
  slate,
}: {
  picks: PicksBySlot;
  slate: SlateGame[];
}) {
  const mortalKey = (() => {
    // The mortal lock is whichever pick_type has is_mortal_lock=true.
    for (const pt of BASE_SLOTS) {
      const k = slotKey(pt, true);
      if (picks[k]) return k;
    }
    return null;
  })();
  const miscKey = slotKey("MISC", false);

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <h2 className="text-sm font-semibold text-fg-muted">Your roster</h2>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {BASE_SLOTS.map((pt) => {
          const key = slotKey(pt, false);
          const onGame = slotGameLabel(picks, slate, key);
          const filled = Boolean(picks[key]);
          return (
            <SlotChip
              key={key}
              label={PICK_TYPE_LABEL[pt]}
              filled={filled}
              detail={onGame}
              teams={slotGameTeams(picks, slate, key)}
            />
          );
        })}
        <SlotChip
          label="Mortal Lock"
          filled={Boolean(mortalKey)}
          detail={mortalKey ? slotGameLabel(picks, slate, mortalKey) : null}
          teams={mortalKey ? slotGameTeams(picks, slate, mortalKey) : null}
          accent
        />
        {/* Matchup only: the free text can be too long for a chip. */}
        <SlotChip
          label={PICK_TYPE_LABEL.MISC}
          filled={Boolean(picks[miscKey])}
          detail={slotGameLabel(picks, slate, miscKey)}
          teams={slotGameTeams(picks, slate, miscKey)}
        />
      </div>
    </div>
  );
}

function SlotChip({
  label,
  filled,
  detail,
  teams,
  accent,
}: {
  label: string;
  filled: boolean;
  detail: string | null;
  teams?: { away: string; home: string } | null;
  accent?: boolean;
}) {
  // Render small static color logos only on a filled slot whose game resolved.
  const showLogos = filled && teams !== null && teams !== undefined;
  return (
    <div
      className={[
        "rounded-md border px-2.5 py-2 text-center",
        filled
          ? accent
            ? "border-accent bg-accent-bg"
            : "border-success-fg bg-success-bg"
          : "border-dashed border-border bg-surface-raised",
      ].join(" ")}
    >
      <div className="text-xs font-medium text-fg-muted">{label}</div>
      <div
        className={[
          "mt-0.5 flex items-center justify-center gap-1 text-xs",
          filled ? "text-fg-muted" : "text-fg-muted",
        ].join(" ")}
      >
        {showLogos && <TeamLogo abbreviation={teams.away} size={16} />}
        <span>{filled ? (detail ?? "filled") : "empty"}</span>
        {showLogos && <TeamLogo abbreviation={teams.home} size={16} />}
      </div>
    </div>
  );
}

/**
 * The dedicated MISC prediction card (DECISION A + B): its OWN card, parallel to
 * the base bets, holding a game-selector `<select>` + a free-text input + Save/
 * Clear. The MISC slot key is `slotKey("MISC", false)` (MISC is never a mortal
 * lock — the backend rejects it via `misc_cannot_mortal_lock`, so there is no
 * mortal-lock toggle here). Autosaves through the same guardrailed select()/
 * clear() path as the base picks; surfaces the owner's saved text + Pending/
 * Correct/Incorrect state; read-only when the window isn't open.
 */
function MiscPickCard({
  season,
  week,
  slate,
  picks,
  editable,
  saving,
  slotError,
  onSelect,
  onClear,
}: {
  season: number;
  week: number;
  slate: SlateGame[];
  picks: PicksBySlot;
  editable: boolean;
  saving: Record<string, boolean>;
  slotError: Record<string, string>;
  onSelect: (item: PickItem) => void;
  onClear: (item: PickItem) => void;
}) {
  const miscPick = picks[slotKey("MISC", false)];

  // Default the game selector to the existing MISC pick's game (if one is saved),
  // else the first slate game. Local state holds the in-progress text + game.
  const [text, setText] = useState<string>(miscPick?.misc_text ?? "");
  const [gameId, setGameId] = useState<number | null>(
    miscPick?.game_id ?? slate[0]?.game_id ?? null,
  );

  const savingMisc = Boolean(saving[slotKey("MISC", false)]);
  // The submit/clear errorKey is scoped to the SELECTED game (errorKey includes
  // game_id) so a 422 lands on this control for the game the user submitted.
  const errKeyGame = gameId ?? miscPick?.game_id ?? slate[0]?.game_id ?? 0;
  const miscError = slotError[errorKey(errKeyGame, "MISC", false)];

  const trimmed = text.trim();
  const saveDisabled =
    !editable || trimmed.length === 0 || gameId === null || savingMisc;

  // Only for the saved pick: the text being typed has no reading yet.
  const reading = miscPick && !savingMisc && (
    <MiscReadingNote
      key={`${season}-${week}-${miscPick.game_id}-${miscPick.misc_text}`}
      season={season}
      week={week}
      editable={editable}
    />
  );

  // Read-only (window not open): show the saved prediction + state with no inputs.
  if (!editable) {
    return (
      <div className="rounded-lg border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-fg-muted">Misc pick</h2>
        {miscPick ? (
          <div className="mt-2 space-y-1">
            <p className="text-sm text-fg">{miscPick.misc_text}</p>
            <MiscStateBadge pick={miscPick} />
            {reading}
          </div>
        ) : (
          <p className="mt-2 text-sm text-fg-muted">
            No misc pick for this week.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg-muted">Misc pick</h2>
        {miscPick && <MiscStateBadge pick={miscPick} />}
      </div>
      <p className="mt-0.5 text-xs text-fg-muted">
        One free-text pick per week, tied to a game. An admin grades it after
        the game.
      </p>

      {slate.length === 0 ? (
        <p className="mt-3 text-sm text-fg-muted">
          No games are scheduled for this week.
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          <label className="block text-xs font-medium text-fg-muted">
            Game
            <select
              value={gameId ?? ""}
              disabled={savingMisc}
              onChange={(e) => setGameId(Number(e.target.value))}
              className={[
                "mt-1 block w-full rounded-md border border-border px-2 py-1.5 text-sm",
                savingMisc ? "cursor-not-allowed opacity-50" : "",
              ].join(" ")}
            >
              {slate.map((g) => (
                <option key={g.game_id} value={g.game_id}>
                  {g.away_team.abbreviation} @ {g.home_team.abbreviation}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-fg-muted">
            Pick
            <textarea
              value={text}
              disabled={savingMisc}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              placeholder="e.g. Mahomes passes for 400+ yards"
              className={[
                "mt-1 block w-full rounded-md border border-border px-2 py-1.5 text-sm",
                savingMisc ? "cursor-not-allowed opacity-50" : "",
              ].join(" ")}
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saveDisabled}
              onClick={() =>
                gameId !== null &&
                onSelect({
                  game_id: gameId,
                  pick_type: "MISC",
                  is_mortal_lock: false,
                  misc_text: trimmed,
                })
              }
              className={[
                "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
                "border-accent-solid bg-accent-solid text-on-accent hover:bg-accent-solid-hover",
                saveDisabled ? "cursor-not-allowed opacity-50" : "",
              ].join(" ")}
            >
              {miscPick ? "Update pick" : "Save pick"}
            </button>

            {miscPick && (
              <button
                type="button"
                disabled={savingMisc}
                onClick={() =>
                  onClear({
                    game_id: miscPick.game_id,
                    pick_type: "MISC",
                    is_mortal_lock: false,
                  })
                }
                title="Clear this pick"
                className={[
                  "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                  "border-danger-fg bg-surface text-danger-fg hover:border-danger-fg",
                  savingMisc ? "cursor-not-allowed opacity-50" : "",
                ].join(" ")}
              >
                Clear
              </button>
            )}

            {savingMisc && (
              <span className="text-xs text-fg-muted">Saving…</span>
            )}
          </div>

          {miscError && <p className="mt-1 text-xs text-danger-fg">{miscError}</p>}
          {reading}
        </div>
      )}
    </div>
  );
}

/** Inline badge for a saved MISC pick's state: Pending / Correct / Incorrect,
 * reusing the page's green/red/gray pill vocabulary. */
function MiscStateBadge({ pick }: { pick: PicksBySlot[string] }) {
  const { result, points } = pick;
  const { label, tone } =
    result === "WIN"
      ? { label: `Correct · ${points} pts`, tone: "green" as const }
      : result === "LOSS"
        ? { label: `Incorrect · ${points} pts`, tone: "red" as const }
        : { label: "Pending", tone: "gray" as const };

  const tones: Record<typeof tone, string> = {
    green: "bg-success-bg text-success-fg ring-success-fg",
    red: "bg-danger-bg text-danger-fg ring-danger-fg",
    gray: "bg-surface-raised text-fg-muted ring-border",
  };

  return (
    <span
      className={[
        "rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset",
        tones[tone],
      ].join(" ")}
    >
      {label}
    </span>
  );
}

/**
 * Per-game PROGRESS chip (issue #40) — reflects game.status, NOT the pick-lock.
 *
 * Picks lock week-wide at the week's first kickoff (see pick_window.py), so a
 * per-game "locked" badge was misleading: it only tagged the games that had
 * individually kicked off, implying the rest were still editable when the whole
 * week was already read-only. This instead surfaces genuinely per-game state:
 *   - SCHEDULED  -> no chip (nothing to say)
 *   - IN_PROGRESS -> "In progress" (accent)
 *   - FINAL      -> "Final" (neutral)
 */
function GameStatusBadge({ status }: { status: GameStatus }) {
  if (status === "SCHEDULED") return null;
  const { label, tone } =
    status === "IN_PROGRESS"
      ? { label: "In progress", tone: "bg-accent-bg text-accent" as const }
      : { label: "Final", tone: "bg-surface-raised text-fg-muted" as const };
  return (
    <span
      className={[
        "rounded-full px-2 py-0.5 text-xs font-medium",
        tone,
      ].join(" ")}
    >
      {label}
    </span>
  );
}

/** One slate game: header (matchup/kickoff/line) + eligible bet options. */
function GameCard({
  game,
  picks,
  editable,
  saving,
  slotError,
  onSelect,
  onClear,
}: {
  game: SlateGame;
  picks: PicksBySlot;
  editable: boolean;
  saving: Record<string, boolean>;
  slotError: Record<string, string>;
  onSelect: (item: {
    game_id: number;
    pick_type: PickType;
    is_mortal_lock: boolean;
  }) => void;
  onClear: (item: {
    game_id: number;
    pick_type: PickType;
    is_mortal_lock: boolean;
  }) => void;
}) {
  // Per-game frozen when the week isn't open OR this game is individually locked.
  const frozen = !editable || game.locked;

  const eligibleTypes = BASE_SLOTS.filter((pt) => game.eligibility[pt]);

  // The team_id the user is "riding" on THIS game via a team-cover pick, if any.
  // Scan all held picks for a FAVORITE_COVER / UNDERDOG_COVER on this game
  // (covers the mortal-lock variant too — both ride the same team). Maps to the
  // ridden team_id; null when the user holds no team-cover pick here (OVER/UNDER,
  // MISC-only, or no pick) — in which case both logos stay full color (neutral).
  const riddenTeamId = (() => {
    for (const pick of Object.values(picks)) {
      if (pick.game_id !== game.game_id) continue;
      if (pick.pick_type === "FAVORITE_COVER") return game.favorite_team_id;
      if (pick.pick_type === "UNDERDOG_COVER") return game.underdog_team_id;
    }
    return null;
  })();

  // A team's logo dims only when there IS a ridden team and it's not this team.
  const dimmed = (teamId: number) =>
    riddenTeamId !== null && riddenTeamId !== teamId;

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5 text-base font-semibold">
            <TeamLogo
              abbreviation={game.away_team.abbreviation}
              dimmed={dimmed(game.away_team.team_id)}
            />
            <span>{game.away_team.display_name}</span>
            <span className="text-fg-muted">@</span>
            <TeamLogo
              abbreviation={game.home_team.abbreviation}
              dimmed={dimmed(game.home_team.team_id)}
            />
            <span>{game.home_team.display_name}</span>
          </div>
          <div className="mt-0.5 text-xs text-fg-muted">
            {formatLocalDateTime(game.kickoff_at)} · {lineSummary(game)}
          </div>
        </div>
        <GameStatusBadge status={game.status} />
      </div>

      {eligibleTypes.length === 0 ? (
        <p className="mt-3 text-sm text-fg-muted">
          No bet options are eligible for this game.
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          {eligibleTypes.map((pt) => (
            <BetOption
              key={pt}
              game={game}
              pickType={pt}
              picks={picks}
              frozen={frozen}
              saving={saving}
              slotError={slotError}
              onSelect={onSelect}
              onClear={onClear}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** A single eligible pick type on a game: base-pick button + mortal-lock toggle. */
function BetOption({
  game,
  pickType,
  picks,
  frozen,
  saving,
  slotError,
  onSelect,
  onClear,
}: {
  game: SlateGame;
  pickType: PickType;
  picks: PicksBySlot;
  frozen: boolean;
  saving: Record<string, boolean>;
  slotError: Record<string, string>;
  onSelect: (item: {
    game_id: number;
    pick_type: PickType;
    is_mortal_lock: boolean;
  }) => void;
  onClear: (item: {
    game_id: number;
    pick_type: PickType;
    is_mortal_lock: boolean;
  }) => void;
}) {
  const baseKey = slotKey(pickType, false);
  const lockKey = slotKey(pickType, true);

  // A base option is "selected" when the base slot for this pick_type points at
  // THIS game. The mortal lock is "selected" when the mortal-lock slot's
  // (game_id, pick_type) matches this game + type.
  const baseSelected = picks[baseKey]?.game_id === game.game_id;
  const lockSelected = picks[lockKey]?.game_id === game.game_id;

  const baseSaving = Boolean(saving[baseKey]);
  const lockSaving = Boolean(saving[lockKey]);

  // Errors are game-scoped so a rejection shows only on THIS game's control,
  // not on every same-type button across cards.
  const baseError = slotError[errorKey(game.game_id, pickType, false)];
  const lockError = slotError[errorKey(game.game_id, pickType, true)];

  const baseDisabled = frozen || baseSaving;
  const lockDisabled = frozen || lockSaving;

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={baseDisabled}
          onClick={() =>
            onSelect({
              game_id: game.game_id,
              pick_type: pickType,
              is_mortal_lock: false,
            })
          }
          className={[
            "rounded-md border px-3 py-1.5 text-sm font-medium transition-colors",
            baseSelected
              ? "border-accent-solid bg-accent-solid text-on-accent"
              : "border-border bg-surface text-fg-muted hover:border-accent",
            baseDisabled ? "cursor-not-allowed opacity-50" : "",
          ].join(" ")}
        >
          {PICK_TYPE_LABEL[pickType]}
        </button>

        {baseSelected && !frozen && (
          <button
            type="button"
            disabled={baseDisabled}
            onClick={() =>
              onClear({
                game_id: game.game_id,
                pick_type: pickType,
                is_mortal_lock: false,
              })
            }
            title="Clear this pick"
            className={[
              "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
              "border-danger-fg bg-surface text-danger-fg hover:border-danger-fg",
              baseDisabled ? "cursor-not-allowed opacity-50" : "",
            ].join(" ")}
          >
            Clear
          </button>
        )}

        <button
          type="button"
          disabled={lockDisabled}
          onClick={() =>
            onSelect({
              game_id: game.game_id,
              pick_type: pickType,
              is_mortal_lock: true,
            })
          }
          title="Designate this as your Mortal Lock"
          className={[
            "rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors",
            lockSelected
              ? "border-accent bg-accent-bg text-accent"
              : "border-border bg-surface text-fg-muted hover:border-accent",
            lockDisabled ? "cursor-not-allowed opacity-50" : "",
          ].join(" ")}
        >
          {lockSelected ? "★ Mortal Lock" : "☆ Mortal Lock"}
        </button>

        {lockSelected && !frozen && (
          <button
            type="button"
            disabled={lockDisabled}
            onClick={() =>
              onClear({
                game_id: game.game_id,
                pick_type: pickType,
                is_mortal_lock: true,
              })
            }
            title="Remove your Mortal Lock"
            className={[
              "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
              "border-danger-fg bg-surface text-danger-fg hover:border-danger-fg",
              lockDisabled ? "cursor-not-allowed opacity-50" : "",
            ].join(" ")}
          >
            ✕ Remove lock
          </button>
        )}

        {(baseSaving || lockSaving) && (
          <span className="text-xs text-fg-muted">Saving…</span>
        )}
      </div>

      {baseError && (
        <p className="mt-1 text-xs text-danger-fg">{baseError}</p>
      )}
      {lockError && lockError !== baseError && (
        <p className="mt-1 text-xs text-danger-fg">{lockError}</p>
      )}
    </div>
  );
}
