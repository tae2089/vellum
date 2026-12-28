import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

const emu = (pt: number) => pt * 12700;
const at = (x: number, y: number, w: number, h: number, child = "") =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/>${child}</a:xfrm>`;
const space = (x: number, y: number, w: number, h: number) =>
  `<a:chOff x="${x}" y="${y}"/><a:chExt cx="${w}" cy="${h}"/>`;
const wsp = (xfrm: string) => `<wps:wsp><wps:spPr>${xfrm}</wps:spPr></wps:wsp>`;
const inner = (xfrm: string, members: string) =>
  `<wpg:grpSp><wpg:grpSpPr>${xfrm}</wpg:grpSpPr>${members}</wpg:grpSp>`;

function boxes(members: string) {
  const top = at(0, 0, emu(100), emu(100), space(0, 0, emu(100), emu(100)));
  const shape = extractShapeFromRun(
    `<w:drawing><wp:inline><wp:extent cx="${emu(100)}" cy="${emu(100)}"/><wpg:wgp><wpg:grpSpPr>${top}</wpg:grpSpPr>${members}</wpg:wgp></wp:inline></w:drawing>`,
  );
  const doc = parsedDocx([]);
  if (shape) doc.blocks.push(shape);
  const shapes = layoutDocxDocument(doc).pages[0]?.shapes ?? [];
  return shapes.map((s) => [s.x, s.y, s.width, s.height].map(Math.round));
}

describe("#2475 nested shape groups", () => {
  it("scales an inner group's own coordinates into its place", () => {
    // The inner group covers the lower right quarter and counts in its own units from 500.
    const nested = inner(
      at(emu(50), emu(50), emu(50), emu(50), space(500, 500, 1000, 1000)),
      wsp(at(500, 500, 1000, 1000)) + wsp(at(1000, 1000, 500, 500)),
    );
    expect(boxes(wsp(at(0, 0, emu(50), emu(50))) + nested)).toEqual([
      [54, 54, 50, 50],
      [104, 104, 50, 50],
      [129, 129, 25, 25],
    ]);
  });

  it("leaves out only the group whose coordinates cannot be read", () => {
    const broken = inner("", wsp(at(0, 0, 10, 10)));
    expect(boxes(broken + wsp(at(0, 0, emu(50), emu(50))))).toEqual([[54, 54, 50, 50]]);
  });
});
