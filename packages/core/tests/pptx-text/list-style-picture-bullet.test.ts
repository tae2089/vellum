import { describe, expect, it } from "vitest";
import { parseShapeLstStyle } from "../../src/adapters/pptx/pptx-style-cache.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";

const levels = parseShapeLstStyle(
  '<a:lvl1pPr><a:buBlip><a:blip r:embed="rId9"/></a:buBlip></a:lvl1pPr>',
  new Map(),
);
const parse = (rels?: ReadonlyMap<string, string>, pPr = "") =>
  parsePptxParagraph(
    `<a:p>${pPr}<a:r><a:t>x</a:t></a:r></a:p>`,
    new Map(),
    1,
    new Map(),
    (lvl) => levels.get(lvl) ?? {},
    1,
    undefined,
    rels,
  );

describe("PPTX picture bullet in a shape list style #3455", () => {
  it("finds the picture through the slide's relationships", () => {
    const paragraph = parse(new Map([["rId9", "ppt/media/dot.png"]]));
    expect(paragraph?.bulletImagePath).toBe("ppt/media/dot.png");
    expect(paragraph?.warning).toBeUndefined();
  });

  it("still falls back with a warning when the slide has no such picture", () => {
    const paragraph = parse(new Map());
    expect(paragraph?.listMarker).toBe("•");
    expect(paragraph?.warning).toContain("picture bullet");
  });

  it("lets a paragraph's own bullet win", () => {
    const own = parse(
      new Map([["rId9", "ppt/media/dot.png"]]),
      '<a:pPr><a:buChar char="-"/></a:pPr>',
    );
    expect([own?.listMarker, own?.bulletImagePath]).toEqual(["-", undefined]);
  });
});
