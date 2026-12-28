import { describe, expect, it } from "vitest";
import { pushBoxBordersPdf } from "../../src/adapters/docx/docx-pdf-draw.js";

const box = { x: 100, y: 500, width: 200, height: 20 };
const drawn = (style: string) => {
  const cmds: string[] = [];
  pushBoxBordersPdf(cmds, { style, sizePt: 1, color: "#000000" }, box);
  return cmds.join("\n");
};
const starts = (pdf: string) => pdf.match(/ m\b/g)?.length ?? 0;

describe("#3489 paragraph and run borders in a PDF exported from DOCX", () => {
  it("draws two lines for a double border", () => {
    expect(starts(drawn("double"))).toBe(8);
    // The two lines of the top edge sit 1.25pt either side of it.
    expect(drawn("double")).toContain("100.00 521.25 m");
    expect(drawn("double")).toContain("100.00 518.75 m");
  });

  it("draws a wave as a path that leaves the straight line", () => {
    const wave = drawn("wave");
    const ys = [...wave.matchAll(/[\d.]+ ([\d.]+) l\b/g)].map((m) => Number(m[1]));
    expect(ys.filter((y) => y > 520.5 && y < 530).length).toBeGreaterThan(3);
  });

  it("keeps a single line and a dashed one as they look on screen", () => {
    expect(drawn("single")).toContain("100.00 520.00 m 300.00 520.00 l S");
    expect(starts(drawn("single"))).toBe(4);
    expect(drawn("dashed")).toContain("[4 2] 0 d ");
  });
});
