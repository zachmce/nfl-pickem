/**
 * Season line chart (issue #446): each player's running total, week by week.
 *
 * The list beside the plot is legend and readout in one: it ranks everyone at
 * the week under the pointer (or the latest week), so touch and keyboard users
 * get the same numbers as a mouse. Clicking a name brings that line forward.
 */
import { useCallback, useState, type KeyboardEvent, type PointerEvent } from "react";

import type { SeasonStandingRow } from "../lib/results";
import { axisTicks, lineStyles, runningTotals } from "../lib/seasonChart";

const HEIGHT = 380;
const PAD = { top: 12, right: 14, bottom: 28, left: 34 };

export default function SeasonChart({
  standings,
  throughWeek,
  myName,
}: {
  standings: SeasonStandingRow[];
  throughWeek: number;
  myName: string | null;
}) {
  const [width, setWidth] = useState(800);
  const [hoverWeek, setHoverWeek] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  // Measured when the box mounts, so the first paint already has the right width.
  const box = useCallback((el: HTMLDivElement) => {
    if (typeof ResizeObserver === "undefined") return; // jsdom
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const styles = lineStyles(standings.map((r) => r.display_name));
  const players = standings.map((row) => ({
    name: row.display_name,
    totals: runningTotals(row, throughWeek),
    ...styles.get(row.display_name)!,
  }));

  const all = players.flatMap((p) => p.totals);
  const low = Math.min(...all); // at most 0: every line starts there
  const ticks = axisTicks(low, Math.max(...all));
  const high = ticks[ticks.length - 1];
  const plotW = Math.max(1, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (week: number) => PAD.left + (week / Math.max(1, throughWeek)) * plotW;
  const y = (total: number) => PAD.top + ((high - total) / (high - low)) * plotH;
  const labelEvery = Math.ceil(throughWeek / Math.max(1, Math.floor(plotW / 36)));

  const week = hoverWeek ?? throughWeek;
  const ranked = [...players].sort(
    (a, b) => b.totals[week] - a.totals[week] || a.name.localeCompare(b.name),
  );
  // SVG paints in order: my line above the rest, the picked line on top.
  const front = (name: string) => (name === picked ? 2 : name === myName ? 1 : 0);
  const painted = [...players].sort((a, b) => front(a.name) - front(b.name));

  function onPointer(e: PointerEvent<SVGSVGElement>) {
    const offset = e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left;
    const w = Math.round((offset / plotW) * throughWeek);
    setHoverWeek(Math.min(throughWeek, Math.max(0, w)));
  }

  function onKey(e: KeyboardEvent) {
    const next = {
      ArrowLeft: week - 1,
      ArrowRight: week + 1,
      Home: 0,
      End: throughWeek,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setHoverWeek(Math.min(throughWeek, Math.max(0, next)));
  }

  const weekLabel = week === 0 ? "Start" : `After week ${week}`;

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 rounded-lg border border-border bg-surface p-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div ref={box} className="min-w-0">
        <svg
          width={width}
          height={HEIGHT}
          className="block touch-pan-y"
          role="slider"
          tabIndex={0}
          aria-label="Season totals by week"
          aria-valuemin={0}
          aria-valuemax={throughWeek}
          aria-valuenow={week}
          aria-valuetext={weekLabel}
          onPointerDown={onPointer}
          onPointerMove={onPointer}
          onPointerLeave={(e) => e.pointerType === "mouse" && setHoverWeek(null)}
          onKeyDown={onKey}
          onBlur={() => setHoverWeek(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={PAD.left}
                x2={PAD.left + plotW}
                y1={y(t)}
                y2={y(t)}
                className={t === 0 ? "stroke-fg-muted" : "stroke-border"}
              />
              <text
                x={PAD.left - 8}
                y={y(t)}
                dy="0.32em"
                textAnchor="end"
                className="fill-fg-muted text-xs tabular-nums"
              >
                {t}
              </text>
            </g>
          ))}
          {Array.from({ length: throughWeek }, (_, i) => i + 1)
            .filter((w) => (throughWeek - w) % labelEvery === 0)
            .map((w) => (
              <text
                key={w}
                x={x(w)}
                y={HEIGHT - 8}
                textAnchor="middle"
                className="fill-fg-muted text-xs"
              >
                W{w}
              </text>
            ))}
          <line
            x1={x(week)}
            x2={x(week)}
            y1={PAD.top}
            y2={PAD.top + plotH}
            className="stroke-fg-muted"
          />
          {painted.map((p) => (
            <g key={p.name} opacity={picked && picked !== p.name ? 0.2 : 1}>
              <polyline
                points={p.totals.map((t, w) => `${x(w)},${y(t)}`).join(" ")}
                fill="none"
                style={{ stroke: p.color }}
                strokeWidth={front(p.name) ? 3.5 : 2}
                strokeDasharray={p.dash}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <circle
                cx={x(week)}
                cy={y(p.totals[week])}
                r={4}
                strokeWidth={2}
                className="stroke-surface"
                style={{ fill: p.color }}
              />
            </g>
          ))}
        </svg>
      </div>

      <div>
        <h2 className="text-sm font-semibold text-fg">{weekLabel}</h2>
        <ul className="mt-2 space-y-0.5">
          {ranked.map((p) => {
            const change = week === 0 ? 0 : p.totals[week] - p.totals[week - 1];
            return (
              <li key={p.name}>
                <button
                  type="button"
                  aria-pressed={picked === p.name}
                  onClick={() => setPicked(picked === p.name ? null : p.name)}
                  className={[
                    "flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-surface-raised",
                    picked === p.name ? "bg-accent-bg" : "",
                  ].join(" ")}
                >
                  <svg width="22" height="8" aria-hidden="true" className="shrink-0">
                    <line
                      x1="1"
                      x2="21"
                      y1="4"
                      y2="4"
                      style={{ stroke: p.color }}
                      strokeWidth="3"
                      strokeDasharray={p.dash}
                    />
                  </svg>
                  <span
                    className={[
                      "min-w-0 flex-1 truncate",
                      p.name === myName ? "font-semibold text-accent" : "text-fg",
                    ].join(" ")}
                  >
                    {p.name}
                  </span>
                  <span className="font-semibold tabular-nums text-fg">{p.totals[week]}</span>
                  <span className="w-7 text-right text-xs tabular-nums text-fg-muted">
                    {change > 0 ? `+${change}` : change}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
