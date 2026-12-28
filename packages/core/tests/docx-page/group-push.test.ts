import { describe, expect, it } from "vitest";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { expandGroup } from "../../src/adapters/docx/docx-page/shape-group.js";

const xfrm = (x: number, y: number, w: number, h: number) =>
  `<a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
const box = (y: number, lines: number) =>
  `<wps:wsp><wps:spPr>${xfrm(0, y, 150, 30)}</wps:spPr><wps:txbx><w:txbxContent>${"<w:p><w:r><w:t>row</w:t></w:r></w:p>".repeat(lines)}</w:txbxContent></wps:txbx><wps:bodyPr><a:spAutoFit/></wps:bodyPr></wps:wsp>`;
const rect = (x: number, y: number) =>
  `<wps:wsp><wps:spPr>${xfrm(x, y, 70, 20)}<a:prstGeom prst="rect"/></wps:spPr></wps:wsp>`;

function members(inner: string) {
  const group = extractShapeFromRun(
    `<wp:extent cx="1905000" cy="762000"/><wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="762000"/><a:chOff x="0" y="0"/><a:chExt cx="1905000" cy="762000"/></a:xfrm></wpg:grpSpPr>${inner}</wpg:wgp>`,
  );
  const laid = { ...group, x: 0, y: 0, width: 150, height: group?.heightPt ?? 0 };
  return { group, shapes: expandGroup(laid as never) };
}

describe("#3495 auto-fit box growing inside a group", () => {
  it("moves the shapes below it down and keeps them inside the group", () => {
    const { group, shapes } = members(box(0, 6) + rect(0, 40));
    const [text, below] = shapes;
    const grown = (group?.heightPt ?? 0) - 60;
    expect(grown).toBeGreaterThan(0);
    expect(below?.y ?? 0).toBeGreaterThan(40);
    expect((below?.y ?? 0) + (below?.height ?? 0)).toBeLessThanOrEqual(
      (group?.heightPt ?? 0) + 0.01,
    );
    expect(text?.y).toBe(0);
  });

  // Common groups: a box that fits, and a shape next to the box rather than under it.
  it("moves nothing when the box fits or the shape is beside it", () => {
    expect(members(box(0, 1) + rect(0, 40)).shapes[1]?.y).toBeCloseTo(40);
    const narrow = box(0, 6).replace(`cx="${150 * 12700}"`, `cx="${70 * 12700}"`);
    expect(members(narrow + rect(75, 40)).shapes[1]?.y).toBeCloseTo(40);
  });
});

describe("#3551 background of a grown box in a group", () => {
  const back = `<wps:wsp><wps:spPr>${xfrm(0, 0, 150, 60)}<a:prstGeom prst="rect"/></wps:spPr></wps:wsp>`;

  it("grows with the box it surrounds", () => {
    const { shapes } = members(back + box(5, 8));
    const [background, text] = shapes;
    const foot = (s?: { y: number; height: number }) => (s?.y ?? 0) + (s?.height ?? 0);
    expect(foot(background)).toBeGreaterThanOrEqual(foot(text));
  });

  it("stays as it was when the box fits", () => {
    expect(members(back + box(5, 1)).shapes[0]?.height).toBeCloseTo(60);
  });
});
