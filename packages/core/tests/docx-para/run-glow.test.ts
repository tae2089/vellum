import { expect, test } from "vitest";
import type { LayoutLine } from "../../src/adapters/docx/docx-layout-types.js";
import { drawRunTextAndMarks } from "../../src/adapters/docx/docx-run-draw.js";
import { DEFAULT_RUN_STYLE } from "../../src/adapters/docx/docx-types.js";

test("#2491 paints a scaled glow using the glyph before drawing its outline normally", () => {
  const operations: [string, number, string][] = [];
  const fake = {
    shadowColor: "transparent",
    shadowBlur: 0,
    strokeStyle: "",
    stack: ["transparent", 0] as [string, number],
    getTransform: () => ({ a: 2, b: 0, c: 0, d: 2 }),
    save() {
      this.stack = [this.shadowColor, this.shadowBlur];
    },
    restore() {
      [this.shadowColor, this.shadowBlur] = this.stack;
    },
    strokeText() {
      operations.push([this.shadowColor, this.shadowBlur, this.strokeStyle]);
    },
  };
  const run: LayoutLine["runs"][number] = {
    text: "Outline",
    x: 0,
    width: 50,
    style: {
      ...DEFAULT_RUN_STYLE,
      outline: true,
      color: "#000000",
      textFillColor: "#db1020",
      glow: { color: "#00c000", radiusPt: 4 },
    },
  };
  drawRunTextAndMarks(fake as unknown as CanvasRenderingContext2D, run, 0, 12, 11, false);
  expect(operations).toEqual([
    ["#00c000", 8, "#db1020"],
    ["transparent", 0, "#db1020"],
  ]);
});
