import { describe, expect, it, vi } from "vitest";
import { measureXlsxTextRows } from "../../src/adapters/xlsx/xlsx-text-layout.js";

const fonts: string[] = [];
vi.mock("../../src/adapters/xlsx/xlsx-cell/row-measure.js", () => ({
  measureForRows: (text: string, { font }: { font: string }) => {
    fonts.push(font);
    // A wide face takes twice the room.
    return text.length * (font.includes("Wide") ? 14 : 7);
  },
}));

const cell = { row: 0, col: 0, ref: "A1", value: "aaaa bbbb cccc", rawType: "s", wrapText: true };

describe("#3481 row heights with the viewer's font", () => {
  it("counts lines with the font the cells are drawn in", () => {
    const plain = measureXlsxTextRows(cell, 80).count;
    const wide = measureXlsxTextRows(cell, 80, '"Wide", sans-serif').count;
    expect(wide).toBeGreaterThan(plain);
    expect(fonts.at(-1)).toContain("Wide");
  });
});
