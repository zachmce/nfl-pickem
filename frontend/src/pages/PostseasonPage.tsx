/**
 * Postseason page: predict the seeds, pick a bracket through the Super Bowl, then
 * follow it. Renders inside AppShell (content only).
 *
 *   - Before the regular season ends: seeds and bracket are both editable.
 *   - Field set: the real seeds replace the prediction (kept, right calls highlighted).
 *   - Locked at the first Wild Card kickoff: results, and everyone's brackets.
 *
 * Every change saves itself; the server re-checks the lock.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "../lib/api";
import { formatLocalDateTime } from "../lib/datetime";
import type {
  Leaderboard,
  LeaderboardRow,
  Picks,
  Postseason,
  Seeds,
  ShareState,
} from "../lib/postseason";
import {
  buildBracket,
  CONFERENCES,
  downloadBracket,
  EMPTY_PICKS,
  getLeaderboard,
  getPostseason,
  hasPrediction,
  prunePicks,
  savePostseason,
  seedsFromStandings,
  shareBracket,
  startingSeeds,
} from "../lib/postseason";
import { ERROR_POSTSEASON, LOADING_POSTSEASON } from "../lib/strings";
import BracketEditor from "./postseason/BracketEditor";
import BracketResults from "./postseason/BracketResults";
import LeaderboardTable from "./postseason/LeaderboardTable";
import OfficialSeeds from "./postseason/OfficialSeeds";
import SeedPicker from "./postseason/SeedPicker";
import type { TeamMap } from "./postseason/shared";

const SAVE_DELAY_MS = 500;
const REFRESH_MS = 60_000;

const BUTTON =
  "rounded border border-border bg-surface px-3 py-2 text-sm font-medium text-fg-muted hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50";

type SaveState = "idle" | "saving" | "saved" | "error";
const SAVE_TEXT: Record<SaveState, string> = {
  idle: "Changes save by themselves",
  saving: "Saving…",
  saved: "Saved",
  error: "Couldn't save your last change.",
};

/** "Sat, Jan 16 · 4:30 PM EST", or only the Eastern day while the time is unknown. */
function lockText(data: Postseason): string {
  if (!data.locks_at) return "Locks at the first Wild Card kickoff";
  const when = data.lock_time_known
    ? formatLocalDateTime(data.locks_at)
    : new Intl.DateTimeFormat(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "America/New_York",
      }).format(new Date(data.locks_at));
  return `Locks at the first Wild Card kickoff: ${when}`;
}

function DownloadButton({
  season,
  disabled = false,
  ready,
}: {
  season: number;
  disabled?: boolean;
  /** Resolves to false when the bracket on screen could not be saved first. */
  ready?: () => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      if (!ready || (await ready())) await downloadBracket(season);
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.message
          : "Couldn't download your bracket. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled || busy}
        className={BUTTON}
        onClick={() => void download()}
      >
        {busy ? "Preparing…" : "Download image"}
      </button>
      {error && (
        <p role="alert" className="text-sm text-danger-fg">
          {error}
        </p>
      )}
    </>
  );
}

function Editor({
  data,
  teams,
  onConflict,
}: {
  data: Postseason;
  teams: TeamMap;
  onConflict: () => void;
}) {
  const official = data.official_seeds;
  const [mySeeds, setMySeeds] = useState<Seeds>(() =>
    hasPrediction(data.my_seeds) ? data.my_seeds : startingSeeds(data.teams),
  );
  const [picks, setPicks] = useState<Picks>(() =>
    prunePicks(official ?? data.my_seeds, data.my_picks),
  );
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [share, setShare] = useState<ShareState | "sending">(data.my_share);
  const [shareError, setShareError] = useState<string | null>(null);
  const seeds = official ?? mySeeds;

  // The unsaved bracket, sent after a short pause or when leaving the page.
  const pending = useRef<{ seeds?: Seeds; picks: Picks } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Saves run one after another so an older one can never land last.
  const queue = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const body = pending.current;
    if (!body) return;
    pending.current = null;
    queue.current = queue.current.then(async () => {
      try {
        await savePostseason(body.picks, body.seeds);
        if (!pending.current) setSaveState("saved");
      } catch (e) {
        // Keep it for the next change, unless there is already a newer one.
        pending.current ??= body;
        setSaveState("error");
        if (e instanceof ApiError && e.status === 409) {
          pending.current = null;
          onConflict();
        }
      }
    });
  }, [onConflict]);

  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  function change(nextSeeds: Seeds, nextPicks: Picks) {
    const kept = prunePicks(nextSeeds, nextPicks);
    if (!official) setMySeeds(nextSeeds);
    setPicks(kept);
    pending.current = { seeds: official ? undefined : nextSeeds, picks: kept };
    setSaveState("saving");
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, SAVE_DELAY_MS);
  }

  /** The server uses what is saved, so the last change has to land first. */
  async function saved(): Promise<boolean> {
    flush();
    await queue.current;
    return !pending.current;
  }

  async function postToDiscord() {
    if (
      !window.confirm(
        "Post your bracket to Discord as it is now? You can do this once.",
      )
    )
      return;
    setShare("sending");
    setShareError(null);
    if (!(await saved())) {
      setShare("available");
      return;
    }
    try {
      await shareBracket();
      setShare("queued");
    } catch (e) {
      setShare("available");
      setShareError(
        e instanceof ApiError
          ? e.message
          : "Couldn't post your bracket. Please try again.",
      );
    }
  }

  const games = buildBracket(seeds, picks);
  const picked = games.filter((g) => g.winner !== null).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm font-medium text-fg">{lockText(data)}</p>
        <p
          role="status"
          className={`text-sm ${saveState === "error" ? "text-danger-fg" : "text-fg-muted"}`}
        >
          {SAVE_TEXT[saveState]}
          {saveState === "error" && (
            <button
              type="button"
              className="ml-2 font-semibold underline"
              onClick={() => {
                setSaveState("saving");
                flush();
              }}
            >
              Try again
            </button>
          )}
        </p>
      </div>

      {official ? (
        <>
          <h2 className="text-lg font-bold">1. The playoff field</h2>
          <OfficialSeeds
            official={official}
            predicted={data.my_seeds}
            teams={teams}
          />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold">1. Playoff teams and seeds</h2>
            <div className="flex gap-2">
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  if (window.confirm("Replace your seeds with today's standings?"))
                    change(seedsFromStandings(data.teams), picks);
                }}
              >
                Use current standings
              </button>
              <button
                type="button"
                className={BUTTON}
                onClick={() => {
                  if (window.confirm("Clear your seeds and your whole bracket?"))
                    change(startingSeeds(data.teams), EMPTY_PICKS);
                }}
              >
                Clear
              </button>
            </div>
          </div>
          <p className="text-sm text-fg-muted">
            Seeds score no points, they set up your matchups. When the regular
            season ends the real seeds take over, and your winners that still fit
            are kept.
          </p>
          <div className="grid gap-6 lg:grid-cols-2">
            {CONFERENCES.map((c) => (
              <SeedPicker
                key={c}
                conference={c}
                order={seeds[c]}
                teams={teams}
                onChange={(order) => change({ ...seeds, [c]: order }, picks)}
              />
            ))}
          </div>
        </>
      )}

      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="text-lg font-bold">2. Bracket</h2>
        <p
          className={`text-sm ${official && picked < 13 ? "font-semibold text-warning-fg" : "text-fg-muted"}`}
        >
          {picked} of 13 games picked
        </p>
      </div>
      <p className="text-sm text-fg-muted">
        Changed your mind? Click a picked team again to clear it.
      </p>
      <BracketEditor
        seeds={seeds}
        picks={picks}
        teams={teams}
        onChange={(next) => change(seeds, next)}
      />

      <section
        aria-label="Show off your bracket"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4"
      >
        <p role="status" className="text-sm text-fg-muted">
          {share === "posted"
            ? "You posted a bracket to Discord. You can still change your picks here."
            : share === "queued"
              ? "Your bracket is on its way to Discord. You can still change your picks here."
              : picked < 13
                ? "Pick all 13 games to download your bracket or show it off on Discord before it locks."
                : "Show off your bracket on Discord. You can do this once, and still change your picks afterwards."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <DownloadButton
            season={data.season}
            disabled={picked < 13}
            ready={saved}
          />
          {(share === "available" || share === "sending") && (
            <button
              type="button"
              disabled={picked < 13 || share === "sending"}
              className={BUTTON}
              onClick={() => void postToDiscord()}
            >
              {share === "sending" ? "Posting…" : "Post to Discord"}
            </button>
          )}
        </div>
        {shareError && (
          <p role="alert" className="w-full text-sm text-danger-fg">
            {shareError}
          </p>
        )}
      </section>
    </div>
  );
}

function PlayerBracket({
  row,
  data,
  teams,
}: {
  row: LeaderboardRow;
  data: Postseason;
  teams: TeamMap;
}) {
  return (
    <div className="space-y-6">
      {row.is_me && <DownloadButton season={data.season} />}
      <div className="grid grid-cols-2 gap-4 sm:max-w-md">
        {[
          ["Points", row.total],
          ["Best possible", row.best_possible],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border p-4">
            <div className="text-sm text-fg-muted">{label}</div>
            <div className="text-2xl font-bold tabular-nums">{value}</div>
          </div>
        ))}
      </div>
      <BracketResults
        real={data.games}
        picks={row.games}
        who={row.is_me ? "You" : row.display_name}
        teams={teams}
      />
      {data.official_seeds && (
        <OfficialSeeds
          official={data.official_seeds}
          predicted={row.seeds}
          teams={teams}
        />
      )}
    </div>
  );
}

function Locked({
  data,
  board,
  teams,
}: {
  data: Postseason;
  board: Leaderboard;
  teams: TeamMap;
}) {
  const [view, setView] = useState<"mine" | "everyone">("mine");
  const [openName, setOpenName] = useState<string | null>(null);
  const mine = board.rows.find((r) => r.is_me);
  const open = board.rows.find((r) => r.display_name === openName);

  return (
    <div className="space-y-6">
      <div className="flex gap-6 border-b border-border">
        {(
          [
            ["mine", "My bracket"],
            ["everyone", "Everyone"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => {
              setView(id);
              setOpenName(null);
            }}
            className={`-mb-px min-h-11 border-b-2 text-sm font-semibold ${
              view === id
                ? "border-accent text-accent"
                : "border-transparent text-fg-muted hover:text-accent"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === "mine" &&
        (mine ? (
          <PlayerBracket row={mine} data={data} teams={teams} />
        ) : (
          <>
            <p className="text-fg-muted">
              You have no bracket this year. Brackets are locked, but you can
              follow the games here.
            </p>
            <BracketResults real={data.games} picks={[]} who="You" teams={teams} />
          </>
        ))}

      {view === "everyone" &&
        (open ? (
          <>
            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => setOpenName(null)}
                className="rounded border border-border bg-surface px-3 py-1 text-sm font-medium text-fg-muted hover:bg-surface-raised"
              >
                ← Everyone
              </button>
              <h2 className="text-lg font-bold">{open.display_name}</h2>
            </div>
            <PlayerBracket row={open} data={data} teams={teams} />
          </>
        ) : board.rows.length ? (
          <LeaderboardTable
            rows={board.rows}
            official={data.official_seeds}
            teams={teams}
            onOpen={(row) => setOpenName(row.display_name)}
          />
        ) : (
          <p className="text-fg-muted">Nobody filled out a bracket this year.</p>
        ))}
    </div>
  );
}

export default function PostseasonPage() {
  const [data, setData] = useState<Postseason | null>(null);
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [failed, setFailed] = useState(false);
  // Remounts the editor on fresh data after the server refused a change.
  const [generation, setGeneration] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(
    () =>
      Promise.all([getPostseason(), getLeaderboard()])
        .then(([d, b]) => {
          setData(d);
          setBoard(b);
          setFailed(false);
        })
        .catch(() => setFailed(true)),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Scores move while games are on. The editor is never refreshed under the player.
  const locked = data?.locked ?? false;
  useEffect(() => {
    if (!locked) return;
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [locked, load]);

  const onConflict = useCallback(() => {
    void load().then(() => {
      setGeneration((g) => g + 1);
      setNotice(
        "The playoff picture changed while this page was open, so your last change was not saved. This is the current state.",
      );
    });
  }, [load]);

  const teams = useMemo(
    () => new Map((data?.teams ?? []).map((t) => [t.id, t])),
    [data],
  );

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Postseason</h1>
        <p className="mt-1 text-sm text-fg-muted">
          {locked
            ? "Brackets are locked. Points come in as games go final."
            : "Pick the playoff teams, then play the bracket through to the Super Bowl."}
          {!locked && board && board.players > 0 &&
            ` ${board.players} ${board.players === 1 ? "player has" : "players have"} started a bracket.`}
        </p>
      </header>
      {notice && (
        <p
          role="alert"
          className="rounded border border-border bg-warning-bg px-3 py-2 text-sm text-warning-fg"
        >
          {notice}
        </p>
      )}
      {!data || !board || data.teams.length === 0 ? (
        <p className="text-fg-muted">
          {failed
            ? ERROR_POSTSEASON
            : data && board
              ? "The standings have not been loaded yet. Check back in a few minutes."
              : LOADING_POSTSEASON}
        </p>
      ) : locked ? (
        <Locked data={data} board={board} teams={teams} />
      ) : (
        <Editor
          key={generation}
          data={data}
          teams={teams}
          onConflict={onConflict}
        />
      )}
    </div>
  );
}
