import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import type { DocxRelationship } from "../../src/adapters/docx/docx-types.js";
import { floatingImage, parsedDocx } from "./parsed-docx.js";

const rels = new Map(
  [
    ["img", "media/a.png"],
    ["link", "https://example.com/"],
    ["bad", "javascript:alert(1)"],
  ].map(([id, target]) => [id, { id, target, type: "" } as DocxRelationship]),
);
const xfrm = '<a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm>';

function links(click: string) {
  const pic = `<pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="p">${click}</pic:cNvPr></pic:nvPicPr><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr>${xfrm}</pic:spPr></pic:pic>`;
  const group = `<wp:extent cx="1270000" cy="635000"/><wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="635000"/><a:chOff x="0" y="0"/><a:chExt cx="1270000" cy="635000"/></a:xfrm></wpg:grpSpPr>${pic}</wpg:wgp>`;
  const block = extractShapeFromRun(group, rels);
  return layoutDocxDocument(parsedDocx([""], { blocks: [block as never] })).pages[0]?.links;
}

describe("#3548 link of a picture inside a shape group", () => {
  it("can be pressed at the picture", () => {
    const [link] = links('<a:hlinkClick r:id="link"/>') ?? [];
    expect(link?.uri).toBe("https://example.com/");
    expect(link?.rect.width).toBeGreaterThan(0.1);
  });

  // Unsafe targets, pictures without links and ordinary floating pictures are as before.
  it("adds nothing for a picture without a safe link", () => {
    expect(links("")).toEqual([]);
    expect(links('<a:hlinkClick r:id="bad"/>')).toEqual([]);
    const plain = parsedDocx([""], { blocks: [floatingImage({}) as never] });
    expect(layoutDocxDocument(plain).pages[0]?.links).toEqual([]);
  });
});
