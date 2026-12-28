import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const emu = (pt: number) => pt * 12700;
const xfrm = (x: number, y: number, w: number, h: number, extra = "") =>
  `<a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/>${extra}</a:xfrm>`;
const wsp = (prst: string, box: string) =>
  `<wps:wsp><wps:spPr>${box}<a:prstGeom prst="${prst}"/></wps:spPr></wps:wsp>`;
const child = `<a:chOff x="0" y="0"/><a:chExt cx="${emu(400)}" cy="${emu(100)}"/>`;
const group = `<w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(50)}"/><wpg:wgp><wpg:grpSpPr>${xfrm(0, 0, 200, 50, child)}</wpg:grpSpPr>${wsp("rect", xfrm(0, 0, 100, 100))}${wsp("ellipse", xfrm(300, 0, 100, 100))}</wpg:wgp></wp:inline></w:drawing>`;

describe("#2475 shape groups", () => {
  it("places every member within the group", () => {
    const shape = extractShapeFromRun(group);
    const doc = parsedDocx([]);
    if (shape) doc.blocks.push(shape);
    const shapes = layoutDocxDocument(doc).pages[0]?.shapes ?? [];
    expect(shapes.map((s) => [s.shapeType, s.x, s.y, s.width, s.height])).toEqual([
      ["rect", 54, 54, 50, 50],
      ["ellipse", 204, 54, 50, 50],
    ]);
  });
});
