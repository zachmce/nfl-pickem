import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../lib/api";
import type { Conference, Leaderboard, Postseason, Seeds } from "../lib/postseason";
import PostseasonPage from "./PostseasonPage";

const mocks = vi.hoisted(() => ({
  getPostseason: vi.fn(),
  getLeaderboard: vi.fn(),
  savePostseason: vi.fn(),
  shareBracket: vi.fn(),
  downloadBracket: vi.fn(),
}));
vi.mock("../lib/postseason", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/postseason")>()),
  ...mocks,
}));

// Eight teams per conference: "City A1" .. "City A8", seeds 1-8, two per division.
const DIVISIONS = ["East", "North", "South", "West"];
const teams = (["AFC", "NFC"] as Conference[]).flatMap((conference, c) =>
  Array.from({ length: 8 }, (_, i) => ({
    id: c * 10 + i + 1,
    abbreviation: `${conference[0]}${i + 1}`,
    display_name: `City ${conference[0]}${i + 1}`,
    conference,
    division: DIVISIONS[i % 4],
    wins: 12 - i,
    losses: 3 + i,
    ties: 0,
    seed: i + 1,
    eliminated: false,
    clinched_division: false,
  })),
);
const SEEDS: Seeds = {
  AFC: [1, 2, 3, 4, 5, 6, 7],
  NFC: [11, 12, 13, 14, 15, 16, 17],
};
const NONE: Seeds = { AFC: Array(7).fill(null), NFC: Array(7).fill(null) };

function state(over: Partial<Postseason> = {}): Postseason {
  return {
    season: 2026,
    locks_at: "2027-01-16T21:30:00Z",
    lock_time_known: true,
    locked: false,
    official_seeds: null,
    teams,
    games: [],
    my_seeds: NONE,
    my_picks: { 1: [], 2: [], 3: [], 4: [] },
    my_share: "available",
    ...over,
  };
}
const board = (over: Partial<Leaderboard> = {}): Leaderboard => ({
  season: 2026,
  locked: false,
  players: 0,
  rows: [],
  ...over,
});

describe("PostseasonPage", () => {
  beforeEach(() => {
    mocks.getLeaderboard.mockResolvedValue(board());
    mocks.savePostseason.mockResolvedValue(state());
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("fills seeds from the standings and saves the bracket by itself", async () => {
    mocks.getPostseason.mockResolvedValue(state());
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<PostseasonPage />);
    fireEvent.click(await screen.findByText("Use current standings"));

    const game = screen.getByRole("group", { name: "A7 at A2" });
    fireEvent.click(within(game).getByRole("button", { name: /A7/ }));
    expect(screen.getByText("1 of 13 games picked")).toBeTruthy();

    await waitFor(() => expect(screen.getByText("Saved")).toBeTruthy(), {
      timeout: 2000,
    });
    expect(mocks.savePostseason).toHaveBeenCalledTimes(1);
    expect(mocks.savePostseason).toHaveBeenCalledWith(
      { 1: [7], 2: [], 3: [], 4: [] },
      SEEDS,
    );
  });

  it("clears a game when the picked team is clicked again", async () => {
    mocks.getPostseason.mockResolvedValue(state({ my_seeds: SEEDS }));
    render(<PostseasonPage />);
    const game = await screen.findByRole("group", { name: "A7 at A2" });
    const button = within(game).getByRole("button", { name: /A2/ });
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("0 of 13 games picked")).toBeTruthy();
    await waitFor(() => expect(mocks.savePostseason).toHaveBeenCalled(), {
      timeout: 2000,
    });
    expect(mocks.savePostseason.mock.calls.at(-1)?.[0][1]).toEqual([]);
  });

  it("saves a pending change when the page is left", async () => {
    mocks.getPostseason.mockResolvedValue(state({ my_seeds: SEEDS }));
    const { unmount } = render(<PostseasonPage />);
    const game = await screen.findByRole("group", { name: "A7 at A2" });
    fireEvent.click(within(game).getByRole("button", { name: /A2/ }));
    unmount();
    await waitFor(() => expect(mocks.savePostseason).toHaveBeenCalledTimes(1));
  });

  it("shows the real seeds, highlights right calls and stops sending seeds", async () => {
    mocks.getPostseason.mockResolvedValue(
      state({
        official_seeds: SEEDS,
        my_seeds: { ...SEEDS, AFC: [2, 1, 3, 4, 5, 6, 8] },
      }),
    );
    render(<PostseasonPage />);
    expect(await screen.findByText(/11 of 14 seeds called exactly/)).toBeTruthy();
    expect(screen.queryByText("Use current standings")).toBeNull();
    const game = screen.getByRole("group", { name: "A7 at A2" });
    fireEvent.click(within(game).getByRole("button", { name: /A2/ }));
    await waitFor(() => expect(mocks.savePostseason).toHaveBeenCalled(), {
      timeout: 2000,
    });
    expect(mocks.savePostseason.mock.calls[0][1]).toBeUndefined();
  });

  // Every favorite wins: 1 beats 2 for the AFC, 11 beats 12 for the NFC.
  const FULL = { 1: [2, 3, 4, 12, 13, 14], 2: [1, 2, 11, 12], 3: [1, 11], 4: [1] };
  const postButton = () =>
    screen.findByRole<HTMLButtonElement>("button", { name: "Post to Discord" });

  it("posts a complete bracket once, after saving the last change", async () => {
    mocks.getPostseason.mockResolvedValue(
      state({ my_seeds: SEEDS, my_picks: { ...FULL, 4: [] } }),
    );
    mocks.shareBracket.mockResolvedValue(undefined);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<PostseasonPage />);
    expect((await postButton()).disabled).toBe(true);
    const final = screen.getByRole("group", { name: /A1.*N1|N1.*A1/ });
    fireEvent.click(within(final).getByRole("button", { name: /A1/ }));

    fireEvent.click(await postButton());
    expect(mocks.shareBracket).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(await postButton());
    expect(await screen.findByText(/on its way to Discord/)).toBeTruthy();
    expect(mocks.savePostseason.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.shareBracket.mock.invocationCallOrder[0],
    );
    expect(screen.queryByRole("button", { name: "Post to Discord" })).toBeNull();
  });

  it("does not post while the last change is unsaved, and shows a refusal", async () => {
    mocks.getPostseason.mockResolvedValue(
      state({ my_seeds: SEEDS, my_picks: { ...FULL, 4: [] } }),
    );
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mocks.savePostseason.mockRejectedValueOnce(new Error("offline"));
    render(<PostseasonPage />);
    await postButton();
    const final = screen.getByRole("group", { name: /A1.*N1|N1.*A1/ });
    fireEvent.click(within(final).getByRole("button", { name: /A1/ }));
    fireEvent.click(await postButton());
    await screen.findByText("Try again");
    expect(mocks.shareBracket).not.toHaveBeenCalled();

    mocks.shareBracket.mockRejectedValueOnce(
      new ApiError(409, "You already posted your bracket"),
    );
    fireEvent.click(await postButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(/already posted/);
  });

  it("downloads the player's own bracket after saving the last change", async () => {
    mocks.getPostseason.mockResolvedValue(
      state({ my_seeds: SEEDS, my_picks: { ...FULL, 4: [] } }),
    );
    mocks.downloadBracket.mockResolvedValue(undefined);
    render(<PostseasonPage />);
    const button = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Download image",
    });
    expect(button.disabled).toBe(true);
    const final = screen.getByRole("group", { name: /A1.*N1|N1.*A1/ });
    const pick = within(final).getByRole("button", { name: /A1/ });
    mocks.savePostseason.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(pick);
    fireEvent.click(button);
    await screen.findByText("Try again");
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(mocks.downloadBracket).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(mocks.downloadBracket).toHaveBeenCalledWith(2026));
    expect(mocks.savePostseason).toHaveBeenCalledTimes(2);

    mocks.downloadBracket.mockRejectedValueOnce(new ApiError(409, "Pick all 13 games first"));
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(/Pick all 13/);
  });

  it("offers a retry when saving fails, and reloads when the server says locked", async () => {
    mocks.getPostseason.mockResolvedValue(state({ my_seeds: SEEDS }));
    mocks.savePostseason.mockRejectedValueOnce(new Error("offline"));
    render(<PostseasonPage />);
    const game = await screen.findByRole("group", { name: "A7 at A2" });
    fireEvent.click(within(game).getByRole("button", { name: /A2/ }));
    const retry = await screen.findByText("Try again", {}, { timeout: 2000 });

    mocks.savePostseason.mockRejectedValueOnce(new ApiError(409, "Brackets are locked"));
    mocks.getPostseason.mockResolvedValue(
      state({ locked: true, official_seeds: SEEDS, my_seeds: SEEDS }),
    );
    fireEvent.click(retry);
    expect((await screen.findByRole("alert")).textContent).toMatch(/not saved/);
    expect(screen.getByText("My bracket")).toBeTruthy();
  });

  it("shows results, points and other players' brackets once locked", async () => {
    mocks.getPostseason.mockResolvedValue(
      state({
        locked: true,
        official_seeds: SEEDS,
        games: [
          {
            round: 1,
            home_team_id: 2,
            away_team_id: 7,
            kickoff_at: "2027-01-16T21:30:00Z",
            kickoff_time_known: true,
            status: "FINAL",
            home_score: 20,
            away_score: 17,
            winner_team_id: 2,
          },
        ],
      }),
    );
    const row = {
      is_me: true,
      display_name: "Me",
      discord_id: null,
      discord_avatar_hash: null,
      rank: 1,
      points: { 1: 1, 2: 0, 3: 0, 4: 0 },
      total: 1,
      best_possible: 3,
      champion_team_id: null,
      champion_alive: false,
      seeds: SEEDS,
      games: [
        {
          round: 1 as const,
          conference: "AFC" as const,
          home_team_id: 2,
          away_team_id: 7,
          winner_team_id: 2,
          points: 1,
          value: 1,
        },
        {
          round: 2 as const,
          conference: "AFC" as const,
          home_team_id: 1,
          away_team_id: 5,
          winner_team_id: 1,
          points: null,
          value: 2,
        },
      ],
    };
    const lost = { ...row.games[0], winner_team_id: 7, points: 0, value: 0 };
    mocks.getLeaderboard.mockResolvedValue(
      board({
        locked: true,
        players: 2,
        rows: [
          row,
          { ...row, is_me: false, display_name: "Rival", rank: 2, total: 0, games: [lost] },
        ],
      }),
    );
    render(<PostseasonPage />);
    expect((await screen.findByText(/You picked A2/)).textContent).toContain("✓");
    expect(screen.getByText("worth 2")).toBeTruthy();

    expect(screen.getByRole("button", { name: "Download image" })).toBeTruthy();

    fireEvent.click(screen.getByText("Everyone"));
    fireEvent.click(screen.getByText("Rival"));
    expect(screen.queryByRole("button", { name: "Download image" })).toBeNull();
    expect(screen.getByText(/Rival picked A7/).textContent).toContain("✗");
  });
});
