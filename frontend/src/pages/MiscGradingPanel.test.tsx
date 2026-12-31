import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import * as admin from "../lib/admin";
import { gameLabel, gradeCounts, type AdminMiscPickRow } from "../lib/admin";
import * as miscRules from "../lib/miscRules";
import MiscGradingPanel from "./MiscGradingPanel";

function row(overrides: Partial<AdminMiscPickRow>): AdminMiscPickRow {
  return {
    user_id: 1,
    display_name: "ada",
    game_id: 10,
    misc_text: "Mahomes 3+ TDs",
    result: "PENDING",
    points: 0,
    away_abbr: "KC",
    home_abbr: "BUF",
    game_status: "FINAL",
    away_score: 24,
    home_score: 21,
    ...overrides,
  };
}

describe("misc grading helpers", () => {
  it("labels the game by status", () => {
    expect(gameLabel(row({}))).toBe("KC @ BUF 24–21 · final");
    expect(gameLabel(row({ game_status: "SCHEDULED", away_score: null, home_score: null }))).toBe(
      "KC @ BUF · not started",
    );
    expect(gameLabel(row({ game_status: "IN_PROGRESS" }))).toBe("KC @ BUF 24–21 · in progress");
  });

  it("counts graded and ungraded picks", () => {
    expect(gradeCounts([row({}), row({ result: "WIN" }), row({ result: "LOSS" })])).toEqual({
      graded: 2,
      ungraded: 1,
    });
  });
});

describe("MiscGradingPanel", () => {
  // globals:false → no auto-cleanup; unmount between tests.
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.spyOn(admin, "getWeekMiscPicks").mockResolvedValue({
      season: 2026,
      week: 6,
      picks: [row({}), row({ user_id: 2, display_name: "bo", result: "WIN", points: 3 })],
    });
  });

  it("opens on the server's default week and shows the summary", async () => {
    render(<MiscGradingPanel />);
    const summary = await screen.findByTestId("misc-grading-summary");
    expect(admin.getWeekMiscPicks).toHaveBeenCalledWith();
    expect(summary.textContent).toContain("Season 2026 · Week 6: 2 picks");
    expect(summary.textContent).toContain("1 graded · 1 ungraded");
    expect((screen.getByLabelText("Week") as HTMLSelectElement).value).toBe("6");
  });

  it("loads the chosen week", async () => {
    render(<MiscGradingPanel />);
    await screen.findByTestId("misc-grading-summary");
    fireEvent.change(screen.getByLabelText("Week"), { target: { value: "4" } });
    fireEvent.click(screen.getByText("Load misc picks"));
    await waitFor(() =>
      expect(admin.getWeekMiscPicks).toHaveBeenLastCalledWith({ season: 2026, week: 4 }),
    );
  });

  it("saves a grade for one row and updates the summary", async () => {
    const grade = vi.spyOn(admin, "gradeMisc").mockResolvedValue({
      id: 99,
      game_id: 10,
      week_id: 6,
      pick_type: "MISC",
      is_mortal_lock: false,
      result: "LOSS",
      points: -1,
    });
    render(<MiscGradingPanel />);
    await screen.findByTestId("misc-grading-summary");

    expect(screen.getAllByText("Save grade")[0]).toHaveProperty("disabled", true);

    fireEvent.click(screen.getAllByText("Incorrect")[0]);
    fireEvent.change(screen.getAllByLabelText("Points")[0], { target: { value: "-1" } });
    fireEvent.click(screen.getAllByText("Save grade")[0]);

    await waitFor(() =>
      expect(grade).toHaveBeenCalledWith(1, 2026, 6, { result: "LOSS", points: -1 }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("misc-grading-summary").textContent).toContain(
        "2 graded · 0 ungraded",
      ),
    );
  });

  it("hides graded rows on request", async () => {
    render(<MiscGradingPanel />);
    await screen.findByTestId("misc-grading-summary");
    expect(screen.getAllByTestId("misc-grade-row")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("Hide graded"));
    expect(screen.getAllByTestId("misc-grade-row")).toHaveLength(1);
  });

  it("preselects what the check found, and only the admin saves it", async () => {
    vi.spyOn(admin, "getWeekMiscPicks").mockResolvedValue({
      season: 2026,
      week: 6,
      picks: [row({}), row({ user_id: 2 }), row({ user_id: 3 })],
    });
    const rule = { state: "ready", reading: "KC wins", confirmed: true, evidence: ["KC 24"] } as const;
    vi.spyOn(miscRules, "getMiscRules").mockResolvedValue(
      new Map([
        [1, { ...rule, user_id: 1, verdict: "hit", evidence: ["KC 24"] }],
        [2, { ...rule, user_id: 2, verdict: "miss", confirmed: false, evidence: [] }],
        [3, { ...rule, user_id: 3, verdict: "manual", evidence: [] }],
      ]),
    );
    const grade = vi.spyOn(admin, "gradeMisc");
    render(<MiscGradingPanel />);
    await screen.findByTestId("misc-grading-summary");
    const points = () =>
      screen.getAllByLabelText("Points").map((e) => (e as HTMLInputElement).value);
    const pressed = (name: string) =>
      screen.getAllByText(name).map((e) => e.getAttribute("aria-pressed"));
    expect(points()).toEqual(["1", "0", "0"]);
    expect(pressed("Correct")).toEqual(["true", "false", "false"]);
    expect(pressed("Incorrect")).toEqual(["false", "true", "false"]);
    const notes = screen.getAllByTestId("misc-rule").map((e) => e.textContent);
    expect(notes[0]).toContain("confirmed by the player");
    expect(notes[0]).toContain("KC 24");
    expect(notes[1]).toContain("not confirmed");
    expect(grade).not.toHaveBeenCalled();

    // Overruling a hit must not leave its point behind.
    fireEvent.click(screen.getAllByText("Incorrect")[0]);
    expect(points()[0]).toBe("0");
  });
});
