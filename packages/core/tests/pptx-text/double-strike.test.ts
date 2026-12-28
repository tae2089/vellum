import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";

const strikeOf = (run: string, lst = "") => {
  const levels = parseShapeLstStyle(lst, new Map());
  const paragraph = parsePptxParagraph(
    `<a:p>${run}</a:p>`,
    new Map(),
    1,
    new Map(),
    (lvl) => levels.get(lvl) ?? {},
  );
  const [first] = paragraph?.runs ?? [];
  return [first?.strike, first?.paint?.strike];
};
const inherited = '<a:lvl1pPr><a:defRPr strike="dblStrike"/></a:lvl1pPr>';

describe("PPTX double strikethrough #2609", () => {
  it("is told apart from a single one", () => {
    expect(strikeOf('<a:r><a:rPr strike="dblStrike"/><a:t>a</a:t></a:r>')).toEqual([true, "dbl"]);
    expect(strikeOf('<a:r><a:rPr strike="sngStrike"/><a:t>a</a:t></a:r>')).toEqual([
      true,
      undefined,
    ]);
  });

  it("is inherited until the run states its own", () => {
    expect(strikeOf("<a:r><a:t>a</a:t></a:r>", inherited)).toEqual([true, "dbl"]);
    const single = '<a:r><a:rPr strike="sngStrike"/><a:t>a</a:t></a:r>';
    expect(strikeOf(single, inherited)).toEqual([true, undefined]);
  });
});
