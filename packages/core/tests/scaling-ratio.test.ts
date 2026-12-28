import { afterEach, describe, expect, it, vi } from "vitest";
import { scalingRatio } from "./helpers/scaling-ratio.js";

/** Runs work of the given cost on a clock of its own; `delays` are added to the first calls. */
function timed(smallMs: number, largeMs: number, delays: number[] = []) {
  let now = 0;
  let calls = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const work = (ms: number) => () => {
    now += ms + (delays[calls] ?? 0);
    calls++;
  };
  return scalingRatio(work(smallMs), work(largeMs), 3.5).ratio;
}

describe("scalingRatio", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is the plain ratio of steady work", () => {
    expect(timed(10, 20)).toBe(2);
    expect(timed(10, 40)).toBe(4);
  });

  it("forgets a machine that was busy for the first rounds", () => {
    // Every large batch of the first seven rounds is held up.
    const delays = Array.from({ length: 72 }, (_, i) => ((i - 2) % 10 >= 5 ? 30 : 0));
    expect(timed(10, 20, delays)).toBe(2);
  });

  it("keeps work that scales quadratically over the limit", () => {
    const delays = Array.from({ length: 200 }, (_, i) => (i * 7) % 5);
    expect(timed(10, 40, delays)).toBeGreaterThan(3.5);
  });
});
