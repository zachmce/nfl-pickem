import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import StandingsPage from "./StandingsPage";
import type { UseStandings } from "./useStandings";

const player = (display_name: string, weekly: number[]) => ({
  display_name,
  season_total: weekly.reduce((a, b) => a + b, 0),
  weekly_scores: Object.fromEntries(weekly.map((s, i) => [String(i + 1), s])),
  discord_id: null,
  discord_avatar_hash: null,
});

vi.mock("../auth/useAuth", () => ({ useAuth: () => ({ user: { display_name: "Ann" } }) }));
vi.mock("./useStandings", () => ({
  useStandings: (): UseStandings => ({
    status: "ok",
    season: 2026,
    currentWeek: 3,
    standings: [player("Bob", [1, 4, 2]), player("Ann", [3, -1, 2])],
    seasonComplete: false,
  }),
}));

const readout = () =>
  screen.getAllByRole("listitem").map((li) => li.textContent);

describe("StandingsPage views (issue #446)", () => {
  afterEach(() => cleanup());

  it("opens on the table and switches to the chart and back", () => {
    render(<StandingsPage />);
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Chart" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(readout()).toEqual(["Bob7+2", "Ann4+2"]);
    fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowLeft" });
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("ranks players at the chosen week, with a -1 week", () => {
    render(<StandingsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Chart" }));
    const chart = screen.getByRole("slider");
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(readout()).toEqual(["Bob5+4", "Ann2-1"]);
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(readout()).toEqual(["Ann3+3", "Bob1+1"]);
  });
});
