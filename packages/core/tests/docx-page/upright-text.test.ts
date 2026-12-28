import { describe, expect, it } from "vitest";
import { drawUpright } from "../../src/adapters/docx/docx-page/upright-text.js";

describe("#2821 upright East Asian text in a turned cell", () => {
  it("turns each East Asian character back and leaves the rest along the line", () => {
    const calls: string[] = [];
    const ctx = {
      save: () => calls.push("save"),
      restore: () => calls.push("restore"),
      translate: () => {},
      rotate: (angle: number) => calls.push(`rotate ${angle === -Math.PI / 2}`),
    } as unknown as CanvasRenderingContext2D;
    drawUpright(ctx, "가AB一", 10, 100, 20, (text) => {
      calls.push(`paint ${text}`);
      return text.length * 10;
    });
    expect(calls).toEqual([
      "save",
      "rotate true",
      "paint 가",
      "restore",
      "paint AB",
      "save",
      "rotate true",
      "paint 一",
      "restore",
    ]);
  });
});
