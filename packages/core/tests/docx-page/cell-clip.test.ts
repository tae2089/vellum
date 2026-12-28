import { describe, expect, it } from "vitest";
import type { LayoutCell } from "../../src/adapters/docx/docx-layout-types.js";
import { drawCellLines } from "../../src/adapters/docx/docx-page/cell-clip.js";

function calls(clipContent?: boolean) {
  const log: string[] = [];
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, key: string) => () => log.push(key),
  }) as unknown as CanvasRenderingContext2D;
  const cell = { x: 0, y: 0, width: 10, height: 10, lines: [], clipContent } as LayoutCell;
  drawCellLines(ctx, cell, () => log.push("lines"));
  return log;
}

describe("#2846 text past an exact row height", () => {
  it("is clipped to the cell only when the cell asks for it", () => {
    expect(calls(true)).toEqual(["save", "beginPath", "rect", "clip", "lines", "restore"]);
    expect(calls()).toEqual(["lines"]);
  });
});
