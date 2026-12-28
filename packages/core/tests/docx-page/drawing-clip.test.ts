import { describe, expect, it } from "vitest";
import { drawClipped } from "../../src/adapters/docx/docx-page/cell-clip.js";

describe("#3486 drawings clipped to their cell", () => {
  it("clips only when the drawing carries a clip", () => {
    const log: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_, key: string) => () => log.push(key),
    }) as unknown as CanvasRenderingContext2D;
    drawClipped(ctx, { x: 0, y: 0, width: 1, height: 1 }, () => log.push("paint"));
    drawClipped(ctx, undefined, () => log.push("free"));
    expect(log).toEqual(["save", "beginPath", "rect", "clip", "paint", "restore", "free"]);
  });
});
