import { describe, expect, it } from "vitest";
import { pushPageBackgroundPdf } from "../../src/adapters/docx/docx-pdf-draw.js";

const edge = { color: "#ff0000", sizePt: 3, style: "single" };
const setup = (pageBorders?: object) =>
  ({ marginTop: 72, marginBottom: 72, marginLeft: 72, marginRight: 72, pageBorders }) as never;
const page = { width: 600, height: 800, pageIndex: 0 };

function drawn(borders?: object, pageIndex = 0, color?: string) {
  const cmds: string[] = [];
  pushPageBackgroundPdf(cmds, color, { ...page, pageIndex }, setup(borders));
  return cmds.join("\n");
}

describe("#3717 page borders in a PDF exported from DOCX", () => {
  it("strokes each side where the screen does", () => {
    const pdf = drawn({ top: edge, bottom: edge, left: edge, right: edge });
    expect(pdf.match(/1\.000 0\.000 0\.000 RG 3\.00 w/g)).toHaveLength(4);
    // 12pt inside the edge without a w:space.
    expect(pdf).toContain("12.00 788.00 m 588.00 788.00 l");
  });

  it("adds nothing without borders, and draws them over the page colour", () => {
    expect(drawn()).toBe("");
    const both = drawn({ top: edge }, 0, "#000000");
    expect(both.indexOf("0.000 0.000 0.000 rg 0 0")).toBeLessThan(both.indexOf("RG 3.00 w"));
  });
});
