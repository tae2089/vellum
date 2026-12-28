import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import type { DocxRelationship } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const rels = new Map<string, DocxRelationship>([
  ["img", { id: "img", target: "media/a.png", type: "image" } as DocxRelationship],
]);
const xfrm = (x: number, y: number) =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="1270000" cy="1270000"/></a:xfrm>`;
const pic = `<pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr>${xfrm(0, 0)}</pic:spPr></pic:pic>`;
const wsp = `<wps:wsp><wps:spPr>${xfrm(1270000, 0)}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></wps:spPr></wps:wsp>`;
const group = (members: string, rot = "") =>
  `<w:drawing><wp:anchor><wp:extent cx="2540000" cy="1270000"/><wpg:wgp><wpg:grpSpPr><a:xfrm${rot}><a:off x="0" y="0"/><a:ext cx="2540000" cy="1270000"/><a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1270000"/></a:xfrm></wpg:grpSpPr>${members}</wpg:wgp></wp:anchor></w:drawing>`;

function laid(xml: string) {
  const block = extractShapeFromRun(xml, rels);
  return layoutDocxDocument(parsedDocx([""], { blocks: [block as never] })).pages[0];
}

describe("#3431 shape group with a picture", () => {
  it("keeps every member, the picture at its own place", () => {
    const page = laid(group(pic + wsp));
    expect(page?.shapes.map((shape) => shape.shapeType)).toEqual(["picture", "rect"]);
    expect(page?.images).toHaveLength(1);
    expect(page?.images[0]).toMatchObject({ grouped: true, width: 100, height: 100 });
  });

  it("turns the members with the group", () => {
    const flat = laid(group(pic + wsp));
    const turned = laid(group(pic + wsp, ' rot="5400000"'));
    const [first, second] = turned?.shapes ?? [];
    expect(second?.rot).toBe(90);
    expect(turned?.images[0]?.pictureStyle?.rot).toBe(90);
    // The members side by side now stand one above the other.
    expect(second?.x).toBeCloseTo(first?.x ?? 0);
    expect((second?.y ?? 0) - (first?.y ?? 0)).toBeCloseTo(100);
    expect(flat?.shapes[1]?.rot).toBeUndefined();
  });

  // A lone picture is not a group.
  it("leaves a picture without a group to the picture reader", () => {
    expect(
      extractShapeFromRun(`<w:drawing><wp:inline>${pic}</wp:inline></w:drawing>`, rels),
    ).toBeNull();
  });
});
