import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

import { slotKey, type PickRead, type SlateGame } from "../lib/picks";
import MyPicksPage from "./MyPicksPage";
import type { UseMyPicks } from "./useMyPicks";

const { useMyPicks } = vi.hoisted(() => ({ useMyPicks: vi.fn() }));
vi.mock("./useMyPicks", () => ({ useMyPicks }));

const game: SlateGame = {
  game_id: 1,
  kickoff_at: null,
  away_team: { team_id: 1, abbreviation: "BAL", display_name: "Baltimore Ravens" },
  home_team: { team_id: 2, abbreviation: "CIN", display_name: "Cincinnati Bengals" },
  spread: null,
  total: null,
  favorite_team_id: null,
  underdog_team_id: null,
  locked: false,
  status: "SCHEDULED",
  home_score: null,
  away_score: null,
  eligibility: {
    UNDERDOG_COVER: false,
    FAVORITE_COVER: false,
    OVER: false,
    UNDER: false,
    MISC: true,
  },
};

const miscPick: PickRead = {
  id: 1,
  game_id: 1,
  week_id: 1,
  pick_type: "MISC",
  is_mortal_lock: false,
  result: "PENDING",
  points: 0,
  misc_text: "Burrow throws five touchdowns",
};

function renderPage(picks: UseMyPicks["picks"]) {
  useMyPicks.mockReturnValue({
    status: "ok",
    currentWeek: {
      season: 2026,
      week: 17,
      window_state: "open",
      window_closes_at: "2027-01-01T01:15:00Z",
      season_complete: false,
      odds_frozen: false,
    },
    slate: [game],
    oddsFrozen: false,
    picks,
    editable: true,
    saving: {},
    slotError: {},
    select: vi.fn(),
    clear: vi.fn(),
  } satisfies UseMyPicks);
  render(<MyPicksPage />);
  const roster = screen.getByText("Your roster").parentElement!;
  return within(roster).getByText("Misc").parentElement!;
}

describe("MyPicksPage roster misc slot (issue #443)", () => {
  afterEach(() => cleanup());

  it("shows empty without a misc pick", () => {
    expect(renderPage({}).textContent).toBe("Miscempty");
  });

  it("shows the matchup, not the free text, once picked", () => {
    const chip = renderPage({ [slotKey("MISC", false)]: miscPick });
    expect(chip.textContent).toBe("MiscBAL @ CIN");
  });
});
