/** Predict one conference: four division winners, three wild cards, then the order. */
import type { Conference, PostseasonTeam } from "../../lib/postseason";
import {
  canMove,
  moveSeed,
  pickDivisionWinner,
  record,
  toggleWildCard,
} from "../../lib/postseason";
import { Card, Logo, type TeamMap } from "./shared";

const DIVISIONS = ["East", "North", "South", "West"];

function TeamChip({
  team,
  selected,
  disabled,
  onClick,
}: {
  team: PostseasonTeam;
  selected: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onClick}
      title={team.display_name}
      className={[
        "min-h-12 rounded border px-1 py-1 text-sm leading-tight",
        selected
          ? "border-accent-solid bg-accent-solid text-on-accent"
          : disabled
            ? "cursor-not-allowed border-border bg-surface-raised text-fg-muted opacity-60"
            : "border-border bg-surface text-fg hover:bg-surface-raised",
      ].join(" ")}
    >
      <span className="block font-semibold">{team.abbreviation}</span>
      <span className="block text-xs">
        {team.eliminated ? "out" : record(team)}
      </span>
    </button>
  );
}

export default function SeedPicker({
  conference,
  order,
  teams,
  onChange,
}: {
  conference: Conference;
  order: (number | null)[];
  teams: TeamMap;
  onChange: (order: (number | null)[]) => void;
}) {
  const own = [...teams.values()].filter((t) => t.conference === conference);
  const winners = order.slice(0, 4);
  const wild = order.slice(4);
  const wildCount = wild.filter((t) => t !== null).length;
  const pool = own
    .filter(
      (t) =>
        wild.includes(t.id) || (!t.eliminated && !winners.includes(t.id)),
    )
    .sort((a, b) => a.seed - b.seed);

  return (
    <Card title={conference}>
      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-fg">Division winners</h4>
        {DIVISIONS.map((division) => {
          const rivals = own.filter((t) => t.division === division);
          const clinched = rivals.find((t) => t.clinched_division);
          return (
            <div key={division} className="flex items-center gap-2">
              <span className="w-11 shrink-0 text-xs text-fg-muted">
                {division}
              </span>
              <div className="grid flex-1 grid-cols-4 gap-1.5">
                {rivals.map((t) => {
                  const selected = winners.includes(t.id);
                  return (
                    <TeamChip
                      key={t.id}
                      team={t}
                      selected={selected}
                      disabled={
                        !selected &&
                        (t.eliminated ||
                          (clinched !== undefined && clinched.id !== t.id))
                      }
                      onClick={() => {
                        // A division that is already won stays filled in.
                        if (!selected || !t.clinched_division)
                          onChange(pickDivisionWinner(order, t.id, teams));
                      }}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold text-fg">
          Wild cards{" "}
          <span className="font-normal text-fg-muted">{wildCount} of 3</span>
        </h4>
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
          {pool.map((t) => {
            const selected = wild.includes(t.id);
            return (
              <TeamChip
                key={t.id}
                team={t}
                selected={selected}
                disabled={!selected && wildCount >= 3}
                onClick={() => onChange(toggleWildCard(order, t.id))}
              />
            );
          })}
        </div>
      </div>

      <div>
        <h4 className="mb-1 text-sm font-semibold text-fg">Seed order</h4>
        <ol>
          {order.map((id, i) => {
            const team = id === null ? undefined : teams.get(id);
            return (
              <li
                key={i}
                className="flex min-h-11 items-center gap-2 border-t border-border text-sm"
              >
                <span className="w-5 font-bold tabular-nums">{i + 1}</span>
                <Logo team={team} />
                <span
                  className={`min-w-0 flex-1 ${team ? "text-fg" : "text-fg-muted"}`}
                >
                  {team?.display_name ??
                    (i < 4 ? "Division winner" : "Wild card")}
                  {team && i === 0 && (
                    <span className="ml-1.5 text-xs text-fg-muted">
                      first-round bye
                    </span>
                  )}
                </span>
                {([-1, 1] as const).map((by) => (
                  <button
                    key={by}
                    type="button"
                    aria-label={`Move seed ${i + 1} ${by < 0 ? "up" : "down"}`}
                    disabled={!team || !canMove(i, by)}
                    onClick={() => onChange(moveSeed(order, i, by))}
                    className="h-11 w-11 text-lg text-accent disabled:cursor-not-allowed disabled:text-fg-muted disabled:opacity-30"
                  >
                    {by < 0 ? "↑" : "↓"}
                  </button>
                ))}
              </li>
            );
          })}
        </ol>
      </div>
    </Card>
  );
}
