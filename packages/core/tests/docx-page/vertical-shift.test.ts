import { describe, expect, it } from "vitest";
import type { LayoutCell } from "../../src/adapters/docx/docx-layout-types.js";
import { verticalFrame } from "../../src/adapters/docx/docx-page/vertical-cell.js";

const cell = (textDirection: LayoutCell["textDirection"], acrossShift?: number): LayoutCell => ({
  x: 10,
  y: 20,
  width: 100,
  height: 80,
  lines: [],
  textDirection,
  ...(acrossShift ? { acrossShift } : {}),
});

describe("#3438 vertical cell text moved across", () => {
  it("moves the way the lines stack", () => {
    for (const [direction, way] of [
      ["tbRl", -1],
      ["btLr", 1],
    ] as const) {
      const plain = verticalFrame(cell(direction));
      expect(verticalFrame(cell(direction, 30))).toEqual({ ...plain, x: plain.x + 30 * way });
    }
  });
});
