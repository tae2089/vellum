import { describe, expect, it } from "vitest";
import { parseXlsxRichRuns } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { drawXlsxTextLayout } from "../../src/adapters/xlsx/xlsx-text-draw.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";
import type { XlsxCell } from "../../src/adapters/xlsx/xlsx-types.js";

const run = (text: string, vert?: string) =>
  `<r>${vert ? `<rPr><vertAlign val="${vert}"/></rPr>` : ""}<t>${text}</t></r>`;

describe("#2857 superscript and subscript runs", () => {
  const runs = parseXlsxRichRuns(
    run("H") + run("2", "subscript") + run("O m") + run("2", "superscript"),
  );

  it("are read even when they are the only run formatting", () => {
    expect(runs?.map((r) => r.text)).toEqual(["H", "2", "O m", "2"]);
    expect(parseXlsxRichRuns(run("H") + run("2", "baseline"))).toBeUndefined();
  });

  it("are drawn smaller, below and above the line", () => {
    const cell: XlsxCell = { row: 0, col: 0, ref: "A1", rawType: "s", value: "H2O m2", runs };
    const box = { x: 0, y: 0, w: 200, h: 24 };
    const layout = layoutXlsxCellText(cell, box, box, (t, s) => t.length * s.size, "serif");
    const drawn: { text: string; y: number; font: string }[] = [];
    const ctx = {
      font: "",
      save() {},
      beginPath() {},
      rect() {},
      clip() {},
      restore() {},
      fillText(text: string, _x: number, y: number) {
        drawn.push({ text, y, font: this.font });
      },
    };
    drawXlsxTextLayout(ctx as unknown as CanvasRenderingContext2D, cell, layout, "#000", undefined);
    const [h, sub, om, sup] = drawn;
    expect(sub.y).toBeGreaterThan(h.y);
    expect(sup.y).toBeLessThan(om.y);
    expect(Number.parseFloat(sub.font.split(" ")[1])).toBeLessThan(
      Number.parseFloat(h.font.split(" ")[1]),
    );
  });
});
