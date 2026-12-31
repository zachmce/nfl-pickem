/**
 * Below a saved misc pick: how it was understood. The player can confirm it or
 * reword the pick; the pick counts either way. Shows nothing on a server that
 * does not read misc picks, or when the reading cannot be loaded.
 */
import { useEffect, useState } from "react";
import { ApiError } from "../lib/api";
import {
  confirmMiscReading,
  getMiscReading,
  miscRulesEnabled,
  type MiscReading,
} from "../lib/miscRules";

const SOON_MS = 3_000;
const LATER_MS = 30_000;
const SOON_TRIES = 15;

/** Give it a `key` with the pick's game and text, so an edit starts it afresh. */
export default function MiscReadingNote({
  season,
  week,
  editable,
}: {
  season: number;
  week: number;
  editable: boolean;
}) {
  const [reading, setReading] = useState<MiscReading | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const run = () => void load().catch(() => {}); // the pick works without it
    const load = async () => {
      if (!(await miscRulesEnabled())) return;
      const found = await getMiscReading(season, week);
      if (cancelled) return;
      setReading(found);
      if (found?.state === "working") {
        tries += 1;
        timer = setTimeout(run, tries < SOON_TRIES ? SOON_MS : LATER_MS);
      }
    };
    run();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [season, week, round]);

  if (!reading) return null;

  const onConfirm = async () => {
    if (!reading.revision) return;
    setSaving(true);
    setError(null);
    try {
      setReading(await confirmMiscReading(season, week, reading.revision));
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
      setRound((n) => n + 1);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid="misc-reading"
      className="mt-3 space-y-1 border-t border-border pt-2 text-xs text-fg-muted"
    >
      {reading.state === "working" && <p>Working out how to check this pick…</p>}
      {reading.state === "manual" && (
        <p>An admin will decide this one by hand: {reading.reading}</p>
      )}
      {reading.state === "ready" && (
        <>
          <p>
            Will be checked as: <span className="font-medium text-fg">{reading.reading}</span>
          </p>
          {reading.confirmed ? (
            <p className="text-success-fg">You confirmed this.</p>
          ) : (
            editable && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void onConfirm()}
                  className="rounded-md border border-border bg-surface px-2 py-1 text-xs font-medium text-fg hover:border-success-fg disabled:cursor-not-allowed disabled:opacity-50"
                >
                  That&apos;s right
                </button>
                <span>Not what you meant? Reword your pick. It counts either way.</span>
              </div>
            )
          )}
        </>
      )}
      {error && <p className="text-danger-fg">{error}</p>}
    </div>
  );
}
