/**
 * Postseason bracket: API calls and the matchup rules for the pick page.
 *
 * The NFL reseeds after the Wild Card round, so matchups are derived from the seeds
 * and the winners picked so far, never stored. `buildBracket` / `prunePicks` mirror
 * backend/app/services/postseason_bracket.py (the server prunes again on save and does
 * all scoring), so change both together.
 */
import { api, apiBlob } from "./api";
import type { GameStatus } from "./calendar";

export type Conference = "AFC" | "NFC";
export const CONFERENCES: Conference[] = ["AFC", "NFC"];
export type Round = 1 | 2 | 3 | 4;
export const ROUNDS: Round[] = [1, 2, 3, 4];

/** Full points for a correct winner. */
export const ROUND_POINTS: Record<Round, number> = { 1: 1, 2: 2, 3: 4, 4: 8 };

/** Seven team ids per conference in seed order; null = not picked yet. */
export type Seeds = Record<Conference, (number | null)[]>;
/** Winning team ids per round. */
export type Picks = Record<Round, number[]>;

export interface PostseasonTeam {
  id: number;
  abbreviation: string;
  display_name: string;
  conference: Conference;
  division: string;
  wins: number;
  losses: number;
  ties: number;
  seed: number;
  eliminated: boolean;
  clinched_division: boolean;
}

export interface PostseasonGame {
  round: Round;
  home_team_id: number | null;
  away_team_id: number | null;
  kickoff_at: string | null;
  kickoff_time_known: boolean;
  status: GameStatus;
  home_score: number | null;
  away_score: number | null;
  winner_team_id: number | null;
}

/** The player's one post to Discord before the lock. */
export type ShareState = "available" | "queued" | "posted";

export interface Postseason {
  season: number;
  locks_at: string | null;
  lock_time_known: boolean;
  locked: boolean;
  official_seeds: Seeds | null;
  teams: PostseasonTeam[];
  games: PostseasonGame[];
  my_seeds: Seeds;
  my_picks: Picks;
  my_share: ShareState;
}

/** One game of a player's bracket as scored by the server. */
export interface ScoredGame {
  round: Round;
  conference: Conference | null;
  home_team_id: number | null;
  away_team_id: number | null;
  winner_team_id: number | null;
  /** null while undecided; `value` is then the most the pick can still earn. */
  points: number | null;
  value: number;
}

export interface LeaderboardRow {
  is_me: boolean;
  display_name: string;
  discord_id: string | null;
  discord_avatar_hash: string | null;
  rank: number;
  points: Record<Round, number>;
  total: number;
  best_possible: number;
  champion_team_id: number | null;
  champion_alive: boolean;
  seeds: Seeds;
  games: ScoredGame[];
}

export interface Leaderboard {
  season: number;
  locked: boolean;
  players: number;
  rows: LeaderboardRow[];
}

export function getPostseason(): Promise<Postseason> {
  return api<Postseason>("/api/postseason");
}

/** `seeds` must be left out once the real field is set. */
export function savePostseason(
  picks: Picks,
  seeds?: Seeds,
): Promise<Postseason> {
  return api<Postseason>("/api/postseason/entry", {
    method: "PUT",
    body: JSON.stringify(seeds ? { seeds, picks } : { picks }),
    // Lets a save started by leaving the page finish.
    keepalive: true,
  });
}

/** Post the saved bracket to Discord. Works once, and only for a complete bracket. */
export function shareBracket(): Promise<void> {
  return api<void>("/api/postseason/entry/share", { method: "POST" });
}

/** Save the player's own bracket as an image file. Never anyone else's. */
export async function downloadBracket(season: number): Promise<void> {
  const url = URL.createObjectURL(await apiBlob("/api/postseason/entry/image"));
  const link = document.createElement("a");
  link.href = url;
  link.download = `bracket-${season}.png`;
  document.body.append(link);
  link.click();
  link.remove();
  // Not right away: some browsers still read the file after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function getLeaderboard(): Promise<Leaderboard> {
  return api<Leaderboard>("/api/postseason/leaderboard");
}

// --- Matchup rules -------------------------------------------------------- //

export interface BracketGame {
  round: Round;
  conference: Conference | null;
  home: number | null;
  away: number | null;
  winner: number | null;
}

export const EMPTY_PICKS: Picks = { 1: [], 2: [], 3: [], 4: [] };

export function isComplete(order: (number | null)[]): order is number[] {
  return order.length === 7 && order.every((t) => t !== null);
}

function game(
  round: Round,
  conference: Conference | null,
  home: number | null,
  away: number | null,
  picks: Picks,
): BracketGame {
  const picked =
    home !== null && away !== null
      ? [home, away].filter((t) => picks[round].includes(t))
      : [];
  // Both picked = the real seeds paired two of your winners: pick again.
  const winner = picked.length === 1 ? picked[0] : null;
  return { round, conference, home, away, winner };
}

function conferenceGames(
  conference: Conference,
  order: (number | null)[],
  picks: Picks,
): BracketGame[] {
  const full = isComplete(order);
  const at = (seed: number) => (full ? order[seed - 1] : null);
  const advancing = (games: BracketGame[]): number[] | null => {
    const won = games.flatMap((g) => (g.winner === null ? [] : [g.winner]));
    return won.length === games.length
      ? won.sort((a, b) => order.indexOf(a) - order.indexOf(b))
      : null;
  };
  const wild = [2, 3, 4].map((s) =>
    game(1, conference, at(s), at(9 - s), picks),
  );
  const won = advancing(wild);
  const divisional = [
    game(2, conference, at(1), won ? won[2] : null, picks),
    game(2, conference, won ? won[0] : null, won ? won[1] : null, picks),
  ];
  const left = advancing(divisional);
  return [
    ...wild,
    ...divisional,
    game(3, conference, left ? left[0] : null, left ? left[1] : null, picks),
  ];
}

/** All 13 games: AFC (3 + 2 + 1), NFC (3 + 2 + 1), Super Bowl. */
export function buildBracket(seeds: Seeds, picks: Picks): BracketGame[] {
  const games = CONFERENCES.flatMap((c) => conferenceGames(c, seeds[c], picks));
  const champion = (c: Conference) =>
    games.find((g) => g.round === 3 && g.conference === c)?.winner ?? null;
  return [...games, game(4, null, champion("AFC"), champion("NFC"), picks)];
}

/** Drop picks that no longer fit; rounds whose matchups are still open keep theirs. */
export function prunePicks(seeds: Seeds, picks: Picks): Picks {
  const games = buildBracket(seeds, picks);
  const seedsDone = CONFERENCES.every((c) => isComplete(seeds[c]));
  // Teams this bracket already has losing cannot win a later round.
  const lostIn = new Map(
    games.flatMap((g) =>
      g.winner === null
        ? []
        : [[g.winner === g.home ? g.away : g.home, g.round] as const],
    ),
  );
  const kept: Picks = { ...EMPTY_PICKS };
  for (const round of ROUNDS) {
    const played = games.filter((g) => g.round === round);
    const winners = new Set(played.map((g) => g.winner));
    kept[round] = picks[round].filter((team) => {
      if (winners.has(team)) return true;
      if ((lostIn.get(team) ?? 5) <= round) return false;
      const home = CONFERENCES.find((c) => seeds[c].includes(team));
      if (!home && seedsDone) return false;
      const conference = round === 4 ? null : home;
      const own = played.filter((g) => g.conference === conference);
      const settled =
        own.length > 0 && own.every((g) => g.home !== null && g.away !== null);
      return !settled;
    });
  }
  return kept;
}

/**
 * Pick `team` to win `g`, dropping later picks that depended on the loser. Picking the
 * current winner again clears the game; later rounds then wait, and come back if the
 * same team is picked again.
 */
export function pickWinner(
  seeds: Seeds,
  picks: Picks,
  g: BracketGame,
  team: number,
): Picks {
  const others = picks[g.round].filter((t) => t !== g.home && t !== g.away);
  const next = g.winner === team ? others : [...others, team];
  return prunePicks(seeds, { ...picks, [g.round]: next });
}

// --- Seeds ---------------------------------------------------------------- //

type TeamMap = Map<number, PostseasonTeam>;

/** Seeds as the standings have them right now. */
export function seedsFromStandings(teams: PostseasonTeam[]): Seeds {
  const order = (c: Conference) =>
    Array.from(
      { length: 7 },
      (_, i) =>
        teams.find((t) => t.conference === c && t.seed === i + 1)?.id ?? null,
    );
  return { AFC: order("AFC"), NFC: order("NFC") };
}

/** An empty prediction, with divisions that are already won filled in. */
export function startingSeeds(teams: PostseasonTeam[]): Seeds {
  const order = (c: Conference) => {
    const won = teams
      .filter((t) => t.conference === c && t.clinched_division)
      .sort((a, b) => a.seed - b.seed)
      .map((t) => t.id);
    return Array.from({ length: 7 }, (_, i) => won[i] ?? null);
  };
  return { AFC: order("AFC"), NFC: order("NFC") };
}

/**
 * Make `team` its division's winner; a displaced winner takes its wild card, if any.
 * Picking the current winner again clears the division.
 */
export function pickDivisionWinner(
  order: (number | null)[],
  team: number,
  teams: TeamMap,
): (number | null)[] {
  const next = [...order];
  const current = next.indexOf(team);
  if (current >= 0 && current < 4) {
    next[current] = null;
    return next;
  }
  const division = teams.get(team)?.division;
  let slot = next.findIndex(
    (t, i) => i < 4 && t !== null && teams.get(t)?.division === division,
  );
  if (slot < 0) slot = next.findIndex((t, i) => i < 4 && t === null);
  const wild = next.indexOf(team);
  if (wild >= 4) next[wild] = next[slot];
  next[slot] = team;
  return next;
}

/** Add or remove a wild card (seeds 5 to 7). */
export function toggleWildCard(
  order: (number | null)[],
  team: number,
): (number | null)[] {
  const next = [...order];
  const at = next.indexOf(team);
  if (at >= 4) next[at] = null;
  else {
    const free = next.findIndex((t, i) => i >= 4 && t === null);
    if (free >= 0) next[free] = team;
  }
  return next;
}

/** Swap two neighbouring seeds. Division winners stay in 1 to 4, wild cards in 5 to 7. */
export function canMove(index: number, by: -1 | 1): boolean {
  const to = index + by;
  return to >= 0 && to < 7 && index < 4 === to < 4;
}

export function moveSeed(
  order: (number | null)[],
  index: number,
  by: -1 | 1,
): (number | null)[] {
  if (!canMove(index, by)) return order;
  const next = [...order];
  [next[index], next[index + by]] = [next[index + by], next[index]];
  return next;
}

/** How a predicted seed turned out, for highlighting the ones called right. */
export function seedCall(
  mine: Seeds,
  official: Seeds,
  conference: Conference,
  index: number,
): "exact" | "in" | "missed" {
  const team = official[conference][index];
  if (mine[conference][index] === team) return "exact";
  return mine[conference].includes(team) ? "in" : "missed";
}

export function exactSeeds(mine: Seeds, official: Seeds): number {
  return CONFERENCES.flatMap((c) =>
    official[c].filter((_, i) => seedCall(mine, official, c, i) === "exact"),
  ).length;
}

export function hasPrediction(seeds: Seeds): boolean {
  return CONFERENCES.some((c) => seeds[c].some((t) => t !== null));
}

// --- Display -------------------------------------------------------------- //

/** "Buffalo Bills" -> "Bills" (every NFL nickname is one word). */
export function nickname(team: PostseasonTeam | undefined): string {
  return team?.display_name.split(" ").at(-1) ?? "To be decided";
}

/** "Buffalo Bills" -> "Buffalo". */
export function city(team: PostseasonTeam | undefined): string {
  return team?.display_name.split(" ").slice(0, -1).join(" ") ?? "";
}

export function record(t: PostseasonTeam): string {
  return `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ""}`;
}

export function roundTitle(round: Round, conference: string | null): string {
  if (round === 1) return "Wild Card · 1 point";
  if (round === 2) return "Divisional · 2 points";
  if (round === 3) return `${conference} Championship · 4 points`;
  return "Super Bowl · 8 points";
}
