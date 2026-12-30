/** The real seeds, highlighting the ones a player had called before Week 18 ended. */
import type { Seeds } from "../../lib/postseason";
import {
  CONFERENCES,
  exactSeeds,
  hasPrediction,
  seedCall,
} from "../../lib/postseason";
import { Card, Logo, type TeamMap } from "./shared";

export default function OfficialSeeds({
  official,
  predicted,
  teams,
}: {
  official: Seeds;
  predicted: Seeds;
  teams: TeamMap;
}) {
  const guessed = hasPrediction(predicted);
  return (
    <div className="space-y-2">
      {guessed && (
        <p className="text-sm text-fg-muted">
          {exactSeeds(predicted, official)} of 14 seeds called exactly. Just for
          bragging rights, seeds score no points.
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        {CONFERENCES.map((c) => (
          <Card key={c} title={`${c} seeds`}>
            <ol>
              {official[c].map((id, i) => {
                const team = id === null ? undefined : teams.get(id);
                const call = guessed
                  ? seedCall(predicted, official, c, i)
                  : "missed";
                return (
                  <li
                    key={id}
                    data-call={guessed ? call : undefined}
                    className={`flex min-h-9 items-center gap-2 border-t border-border px-2 text-sm ${
                      call === "exact" ? "bg-success-bg" : ""
                    }`}
                  >
                    <span className="w-5 font-bold tabular-nums">{i + 1}</span>
                    <Logo team={team} />
                    <span className="flex-1">{team?.display_name}</span>
                    {call === "exact" && (
                      <span className="text-xs font-semibold text-success-fg">
                        ✓ called it
                      </span>
                    )}
                    {call === "in" && (
                      <span className="text-xs text-fg-muted">
                        predicted {predicted[c].indexOf(id) + 1}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          </Card>
        ))}
      </div>
    </div>
  );
}
