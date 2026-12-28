import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";

const theme = new Map<string, string>();
const gradient =
  '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>';
const parse = (defRPr: string, run: string) => {
  const levels = parseShapeLstStyle(`<a:lvl1pPr>${defRPr}</a:lvl1pPr>`, theme);
  return parsePptxParagraph(
    `<a:p>${run}</a:p>`,
    theme,
    1,
    new Map(),
    (lvl) => levels.get(lvl) ?? {},
    0.5,
  )?.runs?.[0];
};
const all = '<a:defRPr sz="2000" u="sng" strike="sngStrike" cap="all" spc="600" baseline="30000"/>';

describe("PPTX list style run properties #2765", () => {
  it.each(["<a:r><a:t>ab</a:t></a:r>", '<a:r><a:rPr lang="en"/><a:t>ab</a:t></a:r>'])(
    "applies them to %s",
    (run) => {
      expect(parse(all, run)).toMatchObject({
        text: "AB",
        underline: true,
        strike: true,
        baseline: 30000,
        letterSpacingPt: 3,
      });
    },
  );

  it("lets the run turn each of them off", () => {
    const run = parse(
      all,
      '<a:r><a:rPr u="none" strike="noStrike" cap="none" spc="0" baseline="0"/><a:t>ab</a:t></a:r>',
    );
    expect(run?.text).toBe("ab");
    for (const key of ["underline", "strike", "baseline", "letterSpacingPt"] as const) {
      expect(run?.[key]).toBeUndefined();
    }
  });

  it("paints an inherited gradient until the run picks a solid color", () => {
    const fill = `<a:defRPr>${gradient}</a:defRPr>`;
    expect(parse(fill, "<a:r><a:t>ab</a:t></a:r>")?.paint?.gradient).toBeDefined();
    const solid =
      '<a:r><a:rPr><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:rPr><a:t>ab</a:t></a:r>';
    expect(parse(fill, solid)?.paint?.gradient).toBeUndefined();
  });
});
