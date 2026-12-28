import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";
import {
  buildPptxTextStyleCascade,
  resolveInheritedLevelStyle,
} from "../../src/adapters/pptx/pptx-text-styles.js";

const theme = new Map<string, string>();
const level =
  '<a:lvl1pPr><a:lnSpc><a:spcPct val="200000"/></a:lnSpc><a:spcBef><a:spcPts val="1800"/></a:spcBef><a:spcAft><a:spcPct val="50000"/></a:spcAft><a:defRPr sz="2000"/></a:lvl1pPr>';
const parse = (inherited: object, pPr = "") =>
  parsePptxParagraph(
    `<a:p>${pPr}<a:r><a:t>x</a:t></a:r></a:p>`,
    theme,
    1,
    new Map(),
    () => inherited,
  );
const expected = { lineSpacingPct: 2, spaceBefore: 18, spaceAfter: 10 };

describe("PPTX spacing inherited from list styles #2774", () => {
  it("reads spacing from master text styles and shape list styles", () => {
    const master = `<p:txStyles><p:bodyStyle>${level}</p:bodyStyle></p:txStyles>`;
    const cascade = buildPptxTextStyleCascade("", master, "", theme);
    const fromMaster = resolveInheritedLevelStyle(cascade, { type: "body", idx: "1" }, 0);
    expect(parse(fromMaster)).toMatchObject(expected);
    expect(parse(parseShapeLstStyle(level, theme).get(0) ?? {})).toMatchObject(expected);
  });

  it("lets the paragraph replace the inherited kind of spacing", () => {
    const inherited = parseShapeLstStyle(level, theme).get(0) ?? {};
    const own = parse(
      inherited,
      '<a:pPr><a:lnSpc><a:spcPts val="3000"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef></a:pPr>',
    );
    expect(own).toMatchObject({ lineSpacingPts: 30, spaceBefore: 0 });
    expect(own?.lineSpacingPct).toBeUndefined();
  });
});
