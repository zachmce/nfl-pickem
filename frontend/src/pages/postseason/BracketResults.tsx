/** A locked bracket: the real games with one player's picks and points on them. */
import type {
  Conference,
  PostseasonGame,
  Round,
  ScoredGame,
} from "../../lib/postseason";
import { CONFERENCES, nickname, ROUND_POINTS, roundTitle } from "../../lib/postseason";
import { formatLocalDateTime } from "../../lib/datetime";
import { Card, Logo, type TeamMap } from "./shared";

const GAMES: Record<Round, number> = { 1: 3, 2: 2, 3: 1, 4: 1 };

function PickLine({
  pick,
  who,
  teams,
}: {
  pick: ScoredGame;
  who: string;
  teams: TeamMap;
}) {
  const name = nickname(teams.get(pick.winner_team_id ?? 0));
  const [style, mark, points] =
    pick.points === null
      ? ["bg-accent-bg text-accent", "", `worth ${pick.value}`]
      : pick.points > 0
        ? ["bg-success-bg text-success-fg", "✓ ", `+${pick.points}`]
        : ["bg-danger-bg text-danger-fg", "✗ ", "0"];
  const half = pick.value > 0 && pick.value < ROUND_POINTS[pick.round];
  return (
    <div
      className={`flex justify-between gap-2 px-3 py-1.5 text-sm font-semibold ${style}`}
    >
      <span>
        {mark}
        {who} picked {name}
        {half && <span className="font-normal"> (other opponent)</span>}
      </span>
      <span>{points}</span>
    </div>
  );
}

function GameCard({
  game,
  picks,
  who,
  teams,
}: {
  game: PostseasonGame;
  picks: ScoredGame[];
  who: string;
  teams: TeamMap;
}) {
  const live = game.status !== "SCHEDULED";
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <div className="space-y-1 px-3 py-2.5 text-sm">
        <div className="text-xs text-fg-muted">
          {game.status === "FINAL"
            ? "Final"
            : live
              ? "In progress"
              : game.kickoff_time_known
                ? formatLocalDateTime(game.kickoff_at)
                : "Time TBD"}
        </div>
        {(
          [
            [game.away_team_id, game.away_score],
            [game.home_team_id, game.home_score],
          ] as const
        ).map(([id, score]) => {
          const team = teams.get(id ?? 0);
          const lost = game.winner_team_id !== null && game.winner_team_id !== id;
          return (
            <div
              key={id}
              className={`flex items-center gap-2 ${lost ? "text-fg-muted" : "font-semibold text-fg"}`}
            >
              <Logo team={team} />
              <span className="flex-1">{nickname(team)}</span>
              <span className="tabular-nums">{live ? score : ""}</span>
            </div>
          );
        })}
      </div>
      {picks.map((p) => (
        <PickLine key={p.winner_team_id} pick={p} who={who} teams={teams} />
      ))}
    </div>
  );
}

export default function BracketResults({
  real,
  picks,
  who,
  teams,
}: {
  real: PostseasonGame[];
  picks: ScoredGame[];
  /** "You" or the player's name. */
  who: string;
  teams: TeamMap;
}) {
  function round(r: Round, conference: Conference | null) {
    const drawn = real.filter(
      (g) =>
        g.round === r &&
        g.home_team_id !== null &&
        g.away_team_id !== null &&
        (r === 4 || teams.get(g.home_team_id)?.conference === conference),
    );
    const mine = picks.filter(
      (p) =>
        p.round === r && p.conference === conference && p.winner_team_id !== null,
    );
    const inGame = (g: PostseasonGame, p: ScoredGame) =>
      p.winner_team_id === g.home_team_id || p.winner_team_id === g.away_team_id;
    // Picks whose team is not in a drawn game: already out, or not placed yet.
    const loose = mine.filter((p) => !drawn.some((g) => inGame(g, p)));
    return (
      <div key={r} className="space-y-2.5">
        {r !== 4 && (
          <h4 className="text-sm font-semibold text-fg">
            {roundTitle(r, conference)}
          </h4>
        )}
        {drawn.map((g, i) => (
          <GameCard
            key={i}
            game={g}
            picks={mine.filter((p) => inGame(g, p))}
            who={who}
            teams={teams}
          />
        ))}
        {drawn.length < GAMES[r] && (
          <p className="rounded-lg border border-dashed border-border px-3 py-2.5 text-sm text-fg-muted">
            {drawn.length ? "Other matchup not set yet" : "Not set yet"}
          </p>
        )}
        {loose.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-border">
            {loose.map((p) => (
              <PickLine
                key={p.winner_team_id}
                pick={p}
                who={who}
                teams={teams}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {CONFERENCES.map((c) => (
        <Card key={c} title={c}>
          <div className="grid gap-6 md:grid-cols-3">
            {([1, 2, 3] as const).map((r) => round(r, c))}
          </div>
        </Card>
      ))}
      <Card title={roundTitle(4, null)}>
        <div className="max-w-xl">{round(4, null)}</div>
      </Card>
    </div>
  );
}
