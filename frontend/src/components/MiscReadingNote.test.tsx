import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ApiError } from "../lib/api";
import * as rules from "../lib/miscRules";
import type { MiscReading } from "../lib/miscRules";
import MiscReadingNote from "./MiscReadingNote";

const ready: MiscReading = { state: "ready", reading: "KC wins", revision: "r1", confirmed: false };

function show(reading: MiscReading | null, editable = true, enabled = true) {
  vi.spyOn(rules, "miscRulesEnabled").mockResolvedValue(enabled);
  const get = vi.spyOn(rules, "getMiscReading").mockResolvedValue(reading);
  render(<MiscReadingNote season={2026} week={17} editable={editable} />);
  return get;
}

describe("MiscReadingNote", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("asks for nothing on a server without misc rules", async () => {
    const get = show(ready, true, false);
    await waitFor(() => expect(rules.miscRulesEnabled).toHaveBeenCalled());
    expect(get).not.toHaveBeenCalled();
    expect(screen.queryByTestId("misc-reading")).toBeNull();
  });

  it("confirms the reading that was shown", async () => {
    show(ready);
    const confirm = vi
      .spyOn(rules, "confirmMiscReading")
      .mockResolvedValue({ ...ready, confirmed: true });
    fireEvent.click(await screen.findByText("That's right"));
    await screen.findByText("You confirmed this.");
    expect(confirm).toHaveBeenCalledWith(2026, 17, "r1");
  });

  it("shows the new reading when the old one is gone", async () => {
    const get = show(ready);
    vi.spyOn(rules, "confirmMiscReading").mockRejectedValue(
      new ApiError(409, "The reading changed."),
    );
    const button = await screen.findByText("That's right");
    get.mockResolvedValue({ ...ready, reading: "BUF wins", revision: "r2" });
    fireEvent.click(button);
    await screen.findByText("BUF wins");
    expect(screen.getByText("The reading changed.")).toBeTruthy();
  });

  it("has no button once picks are closed", async () => {
    show(ready, false);
    await screen.findByText("KC wins");
    expect(screen.queryByText("That's right")).toBeNull();
  });

  it("asks again while the pick is being read", async () => {
    vi.useFakeTimers();
    const get = show({ state: "working" });
    await vi.advanceTimersByTimeAsync(10);
    get.mockResolvedValue({ state: "manual", reading: "medical tent visits" });
    await vi.advanceTimersByTimeAsync(3_100);
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("misc-reading").textContent).toContain("medical tent visits");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
