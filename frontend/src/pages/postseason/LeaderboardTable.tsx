/** Everyone's postseason points; a name opens that player's bracket. */
import type { LeaderboardRow, Seeds } from "../../lib/postseason";
import {
  exactSeeds,
  hasPrediction,
  nickname,
  ROUNDS,
} from "../../lib/postseason";
import Avatar from "../../components/Avatar";
import { Logo, type TeamMap } from "./shared";

const HEADINGS = ["Wild Card", "Divisional", "Conference", "Super Bowl"];

export default function LeaderboardTable({
  rows,
  official,
  teams,
  onOpen,
}: {
  rows: LeaderboardRow[];
  official: Seeds | null;
  teams: TeamMap;
  onOpen: (row: LeaderboardRow) => void;
}) {
  const th = "px-3 py-2 font-semibold whitespace-nowrap";
  const td = "px-3 py-2 tabular-nums";
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="min-w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-border text-right text-fg-muted">
            <th className={th}>Rank</th>
            <th className={`${th} text-left`}>Player</th>
            {HEADINGS.map((h) => (
              <th key={h} className={th}>
                {h}
              </th>
            ))}
            <th className={th}>Total</th>
            <th className={th}>Best possible</th>
            <th className={`${th} text-left`}>Champion</th>
            <th className={th}>Seeds called</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const champion = teams.get(row.champion_team_id ?? 0);
            return (
              <tr
                key={row.display_name}
                className={`border-b border-border text-right last:border-0 ${row.is_me ? "bg-accent-bg" : ""}`}
              >
                <td className={td}>{row.rank}</td>
                <td className="px-3 py-1 text-left">
                  <button
                    type="button"
                    onClick={() => onOpen(row)}
                    className="flex min-h-9 items-center gap-2 font-semibold whitespace-nowrap text-accent hover:underline"
                  >
                    <Avatar
                      discordId={row.discord_id}
                      avatarHash={row.discord_avatar_hash}
                      displayName={row.display_name}
                    />
                    {row.display_name}
                  </button>
                </td>
                {ROUNDS.map((r) => (
                  <td key={r} className={td}>
                    {row.points[r]}
                  </td>
                ))}
                <td className={`${td} font-bold`}>{row.total}</td>
                <td className={td}>{row.best_possible}</td>
                <td className="px-3 py-2 text-left whitespace-nowrap">
                  {champion ? (
                    <span
                      className={`flex items-center gap-1.5 ${row.champion_alive ? "" : "text-danger-fg"}`}
                    >
                      <Logo team={champion} />
                      {nickname(champion)}
                      {!row.champion_alive && " (out)"}
                    </span>
                  ) : (
                    "–"
                  )}
                </td>
                <td className={td}>
                  {official && hasPrediction(row.seeds)
                    ? `${exactSeeds(row.seeds, official)}/14`
                    : "–"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
