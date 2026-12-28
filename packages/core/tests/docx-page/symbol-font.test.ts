import { describe, expect, it } from "vitest";
import { parseSingleRunBody } from "../../src/adapters/docx/docx-run-parser.js";
import type { DocxRun, DocxRunStyle } from "../../src/adapters/docx/docx-types.js";

function parse(body: string, fontFamily = "serif") {
  const runs: DocxRun[] = [];
  parseSingleRunBody(body, { fontFamily } as DocxRunStyle, undefined, () => runs, [], []);
  return { text: runs.map((r) => r.text).join(""), font: runs[0]?.style.fontFamily };
}
const sym = (font: string, code: string) => `<w:sym w:font="${font}" w:char="${code}"/>`;

describe("#2508 Symbol and Wingdings", () => {
  it("maps w:sym through the font's own table", () => {
    const symbol = ["F061", "F06D", "F0B0", "F0B1", "F0A3", "F0B4", "F0E5", "F0E0"];
    expect(parse(symbol.map((code) => sym("Symbol", code)).join("")).text).toBe("αμ°±≤×∑◊");
    expect(
      parse(["F04A", "F028", "F02A", "F0FC", "F0E0"].map((c) => sym("Wingdings", c)).join("")).text,
    ).toBe("☺☎✉✓→");
  });

  it("decodes text written in the Symbol font and drops that font", () => {
    expect(parse("<w:t>abm = D</w:t>", "Symbol")).toEqual({ text: "αβμ = Δ", font: "sans-serif" });
    expect(parse("<w:t>abm</w:t>")).toEqual({ text: "abm", font: "serif" });
  });
});
