/** Pick every winner; matchups and home fields follow from the seeds. */
import type { BracketGame, Picks, Round, Seeds } from "../../lib/postseason";
import {
  buildBracket,
  city,
  CONFERENCES,
  isComplete,
  nickname,
  pickWinner,
  roundTitle,
} from "../../lib/postseason";
import { Card, Logo, type TeamMap } from "./shared";

const FOOTNOTE: Partial<Record<Round, string>> = {
  2: "The 1 seed hosts the lowest seed left",
  3: "Higher seed hosts",
};

export default function BracketEditor({
  seeds,
  picks,
  teams,
  onChange,
}: {
  seeds: Seeds;
  picks: Picks;
  teams: TeamMap;
  onChange: (picks: Picks) => void;
}) {
  const games = buildBracket(seeds, picks);

  function gameCard(g: BracketGame, key: number) {
    const home = g.home === null ? undefined : teams.get(g.home);
    const ready = g.home !== null && g.away !== null;
    return (
      <div
        key={key}
        role="group"
        aria-label={
          ready
            ? `${nickname(teams.get(g.away ?? 0))} at ${nickname(home)}`
            : "Matchup not decided"
        }
        className={`space-y-1.5 rounded-lg border p-2.5 ${
          ready && g.winner === null ? "border-accent" : "border-border"
        }`}
      >
        <div className="text-xs text-fg-muted">
          {g.round === 4
            ? "Neutral site"
            : home
              ? `at ${city(home)}`
              : g.round === 1
                ? "Set the seeds first"
                : "Pick the round before first"}
        </div>
        {[g.away, g.home].map((id, i) => {
          const team = id === null ? undefined : teams.get(id);
          const selected = id !== null && g.winner === id;
          const seed = team ? seeds[team.conference].indexOf(team.id) + 1 : null;
          return (
            <button
              key={i}
              type="button"
              aria-pressed={selected}
              disabled={!ready}
              onClick={() => {
                if (id !== null && !selected)
                  onChange(pickWinner(seeds, picks, g, id));
              }}
              className={[
                "flex min-h-11 w-full items-center gap-2 rounded border px-3 text-left text-sm font-semibold",
                selected
                  ? "border-accent-solid bg-accent-solid text-on-accent"
                  : ready
                    ? "border-border bg-surface text-fg hover:bg-surface-raised"
                    : "cursor-not-allowed border-border bg-surface-raised text-fg-muted",
              ].join(" ")}
            >
              {seed && <span className="w-3 tabular-nums">{seed}</span>}
              <Logo team={team} />
              <span className="flex-1">{nickname(team)}</span>
              {i === 1 && team && g.round !== 4 && (
                <span className="text-xs font-normal">home</span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  const final = games[games.length - 1];
  const champion = final.winner === null ? undefined : teams.get(final.winner);

  return (
    <div className="space-y-6">
      {CONFERENCES.map((c) => (
        <Card key={c} title={c}>
          {!isComplete(seeds[c]) && (
            <p className="text-sm text-fg-muted">
              Pick all seven {c} seeds to open this half of the bracket.
            </p>
          )}
          <div className="grid gap-6 md:grid-cols-3">
            {([1, 2, 3] as const).map((round) => (
              <div key={round} className="space-y-2.5">
                <h4 className="text-sm font-semibold text-fg">
                  {roundTitle(round, c)}
                </h4>
                {games
                  .filter((g) => g.round === round && g.conference === c)
                  .map(gameCard)}
                <p className="text-xs text-fg-muted">
                  {round === 1
                    ? isComplete(seeds[c]) &&
                      `${nickname(teams.get(seeds[c][0]))} (1) have the bye`
                    : FOOTNOTE[round]}
                </p>
              </div>
            ))}
          </div>
        </Card>
      ))}
      <Card title={roundTitle(4, null)}>
        <div className="grid items-center gap-6 md:grid-cols-3">
          <div className="md:col-span-2">{gameCard(final, 0)}</div>
          <div>
            <div className="text-sm text-fg-muted">Your champion</div>
            <div className="flex items-center gap-2 text-xl font-bold">
              <Logo team={champion} size={28} />
              {champion?.display_name ?? "Not picked yet"}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
}
