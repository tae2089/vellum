import { describe, expect, it } from "vitest";
import { groupMembers } from "../../src/adapters/docx/docx-page/shape-group.js";
import type { DocxShapeBlock } from "../../src/adapters/docx/docx-types.js";

const xf = (x: number, attrs = "") =>
  `<a:xfrm${attrs}><a:off x="${x}" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>`;
const frame = (attrs = "") =>
  `<wpg:grpSpPr><a:xfrm${attrs}><a:off x="0" y="0"/><a:ext cx="300" cy="100"/><a:chOff x="0" y="0"/><a:chExt cx="300" cy="100"/></a:xfrm></wpg:grpSpPr>`;
const wsp = (x: number, attrs = "") => `<wps:wsp><wps:spPr>${xf(x, attrs)}</wps:spPr></wps:wsp>`;
const read = (): DocxShapeBlock => ({ kind: "shape", shapeType: "rect", widthPt: 1, heightPt: 1 });
const lefts = (group: string) =>
  groupMembers(group, (xml) => {
    const rot = /rot="(\d+)"/.exec(xml)?.[1];
    return { ...read(), ...(rot ? { rot: Number(rot) / 60000 } : {}) };
  }).map((m) => [
    m.left,
    m.shape.kind === "shape" ? m.shape.rot : 0,
    m.shape.kind === "shape" && m.shape.flipH,
  ]);

describe("#3547 group flips and inner group turns", () => {
  it("mirrors the members of a flipped group", () => {
    const [first, second] = lefts(frame(' flipH="1"') + wsp(0, ' rot="1800000"') + wsp(200));
    expect(first?.[0]).toBeCloseTo(2 / 3);
    expect(first?.slice(1)).toEqual([-30, true]);
    expect(second?.[0]).toBeCloseTo(0);
  });

  it("turns the members of an inner group round its middle", () => {
    const inner = `<wpg:grpSp>${frame(' rot="10800000"')}${wsp(0)}${wsp(200)}</wpg:grpSp>`;
    const [first, second] = lefts(frame() + inner);
    expect(first?.[0]).toBeCloseTo(2 / 3);
    expect(second?.[0]).toBeCloseTo(0);
    expect(first?.[1]).toBe(180);
  });

  // An ordinary group is placed as it was.
  it("leaves a group without transforms alone", () => {
    const members = lefts(frame() + wsp(0) + wsp(200));
    expect(members.map((m) => m[0])).toEqual([0, 2 / 3]);
    expect(members[0]?.[1]).toBeUndefined();
  });
});
