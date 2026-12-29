/** Small pieces shared by the postseason views. */
import type { PostseasonTeam } from "../../lib/postseason";
import { teamLogoUrl } from "../../lib/teamLogos";

export type TeamMap = Map<number, PostseasonTeam>;

export function Logo({
  team,
  size = 20,
}: {
  team: PostseasonTeam | undefined;
  size?: number;
}) {
  if (!team) return null;
  return (
    <img
      src={teamLogoUrl(team.abbreviation)}
      alt=""
      width={size}
      height={size}
      className="inline-block shrink-0 object-contain"
      onError={(e) => {
        e.currentTarget.style.display = "none";
      }}
    />
  );
}

export function Card({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="space-y-4 rounded-lg border border-border bg-surface p-4"
    >
      <h3 className="text-lg font-bold text-fg">{title}</h3>
      {children}
    </section>
  );
}
