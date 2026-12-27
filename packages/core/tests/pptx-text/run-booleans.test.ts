import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";
import { buildPptxTextStyleCascade } from "../../src/adapters/pptx/pptx-text-styles.js";

const theme = new Map<string, string>();
const flags = (rPr: string, inherited = {}) => {
  const p = parsePptxParagraph(
    `<a:p><a:r><a:rPr ${rPr}/><a:t>x</a:t></a:r></a:p>`,
    theme,
    1,
    new Map(),
    () => inherited,
  );
  return { bold: p?.runs?.[0]?.bold, italic: Boolean(p?.runs?.[0]?.italic) };
};

describe("PPTX xsd:boolean text flags #2698", () => {
  it("reads true and false on run properties", () => {
    expect(flags('b="true" i="true"')).toEqual({ bold: true, italic: true });
    expect(flags('b="false" i="false"', { bold: true, italic: true })).toEqual({
      bold: false,
      italic: false,
    });
  });

  it("reads true on list style default run properties", () => {
    const lst = '<a:lvl1pPr><a:defRPr b="true" i="true"/></a:lvl1pPr>';
    const master = `<p:txStyles><p:bodyStyle>${lst}</p:bodyStyle></p:txStyles>`;
    const cascade = buildPptxTextStyleCascade("", master, "", theme);
    expect(cascade.bodyLevels.get(0)).toMatchObject({ bold: true, italic: true });
    expect(parseShapeLstStyle(lst, theme).get(0)).toMatchObject({ bold: true, italic: true });
  });
});
