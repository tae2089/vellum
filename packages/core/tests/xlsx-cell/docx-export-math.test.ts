import { describe, expect, it } from "vitest";
import { pushPdfRunText } from "../../src/adapters/docx/docx-pdf-draw.js";

const style = { fontSize: 12, color: "#000000", fontFamily: "serif" };
const math = ["x=", { num: ["1"], den: ["2"], bar: true }];

describe("#3406 a stacked fraction in a PDF exported from DOCX", () => {
  it("writes the parts above and below a bar, and reads as one line", () => {
    const cmds: string[] = [];
    const run = { text: "x=1/2", x: 0, width: 40, style: { ...style, math } };
    const at: Array<[string, number, number]> = [];
    const width = pushPdfRunText(cmds, run as never, 100, 500, 12, (_own, text, _r, x, y) => {
      at.push([text, x, y]);
      return 0;
    });
    expect(width).toBe(40);
    const [left, num, den] = at;
    expect(at.map(([text]) => text)).toEqual(["x=", "1", "2"]);
    expect(num?.[2]).toBeGreaterThan(left?.[2] ?? 0);
    expect(den?.[2]).toBeLessThan(left?.[2] ?? 0);
    expect(num?.[1]).toBeGreaterThan(left?.[1] ?? 0);
    const pdf = cmds.join("\n");
    expect(pdf).toContain("/ActualText <FEFF0078003d0031002f0032>");
    expect(pdf).toMatch(/0\.000 0\.000 0\.000 rg [\d.]+ [\d.]+ [\d.]+ [\d.]+ re f/);
    expect(pdf.trim().endsWith("EMC")).toBe(true);
  });
});
