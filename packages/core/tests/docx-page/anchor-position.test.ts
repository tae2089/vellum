import { describe, expect, it } from "vitest";
import { parseAnchor } from "../../src/adapters/docx/docx-anchor.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const position = (axis: "H" | "V", from: string, value: string) =>
  `<wp:position${axis} relativeFrom="${from}">${value}</wp:position${axis}>`;
const align = (value: string) => `<wp:align>${value}</wp:align>`;
const offset = (pt: number) => `<wp:posOffset>${pt * 12700}</wp:posOffset>`;

/** A 100×60pt unwrapped picture before a one-line paragraph, on a 595×842pt page with 54pt margins. */
function place(horizontal: string, vertical: string, page = 0) {
  const anchor = parseAnchor(`<wp:anchor>${horizontal}${vertical}<wp:wrapNone/></wp:anchor>`);
  const doc = parsedDocx(["text"]);
  doc.blocks.unshift({
    kind: "image",
    mediaPath: "a.png",
    widthPt: 100,
    heightPt: 60,
    floating: true,
    anchor,
  });
  for (let i = 0; i < page; i++) doc.blocks.unshift({ kind: "pageBreak" });
  const [image] = layoutDocxDocument(doc).pages[page]?.images ?? [];
  return [image?.x, image?.y];
}

describe("#2931 positionV", () => {
  const x = position("H", "column", offset(0));
  it("follows the paragraph, page and margin", () => {
    expect(place(x, position("V", "paragraph", offset(60)))[1]).toBe(114);
    expect(place(x, position("V", "page", align("bottom")))[1]).toBe(782);
    expect(place(x, position("V", "page", offset(100)))[1]).toBe(100);
    expect(place(x, position("V", "margin", align("top")))[1]).toBe(54);
    expect(place(x, position("V", "margin", align("center")))[1]).toBe(391);
    expect(place(x, position("V", "bottomMargin", align("top")))[1]).toBe(788);
  });
});

describe("#2933 positionH areas and facing-page alignment", () => {
  const y = position("V", "paragraph", offset(0));
  it("uses the outer margins", () => {
    expect(place(position("H", "leftMargin", align("left")), y)[0]).toBe(0);
    expect(place(position("H", "rightMargin", align("right")), y)[0]).toBe(495);
    expect(place(position("H", "rightMargin", offset(5)), y)[0]).toBe(546);
  });

  it("swaps inside and outside between odd and even pages", () => {
    const inside = position("H", "page", align("inside"));
    const outside = position("H", "page", align("outside"));
    expect([place(inside, y)[0], place(outside, y)[0]]).toEqual([0, 495]);
    expect([place(inside, y, 1)[0], place(outside, y, 1)[0]]).toEqual([495, 0]);
    expect(place(position("H", "insideMargin", align("left")), y, 1)[0]).toBe(541);
  });
});
