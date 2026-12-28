import { describe, expect, it } from "vitest";
import { pushShapedRunPdf } from "../../src/adapters/docx/docx-pdf-gradient.js";

const style = { fontSize: 12, color: "#000000", fontFamily: "sans-serif" };

function shaped(text: string, turned: boolean, extra: object = {}) {
  const pieces: Array<[string, number]> = [];
  const cmds: string[] = [];
  const run = { text, x: 0, width: 12, style: { ...style, ...extra } };
  pushShapedRunPdf(cmds, run as never, 0, 0, 12, turned, (r, x) => {
    pieces.push([r.text, x]);
    return 12;
  });
  return { pieces, pdf: cmds.join("\n") };
}

describe("#3727 vertical punctuation and stacked characters in a PDF exported from DOCX", () => {
  it("stands East Asian characters upright, punctuation in its vertical form", () => {
    const { pieces, pdf } = shaped("「가。A", true);
    expect(pieces.map(([text]) => text)).toEqual(["﹁", "가", "︒", "A"]);
    expect(pdf.match(/^0 1 -1 0 [\d.-]+ [\d.-]+ cm$/gm)).toHaveLength(3);
  });

  it("leaves a line that is not turned, or a sideways one, as it is", () => {
    const { pieces, pdf } = shaped("「가", false);
    expect(pieces.map(([text]) => text)).toEqual(["「가"]);
    expect(pdf).toBe("");
  });

  it("writes stacked parts over each other", () => {
    const { pieces } = shaped("○인", false, { overstrike: ["○", "인"] });
    expect(pieces.map(([text]) => text)).toEqual(["○", "인"]);
    expect(Math.abs((pieces[0]?.[1] ?? 0) - (pieces[1]?.[1] ?? 99))).toBeLessThan(6);
  });
});
