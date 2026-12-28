import { describe, expect, it } from "vitest";
import { layoutRows, xmlCell, xmlTable } from "./layout-rows.js";

const place = (attrs: string) =>
  layoutRows(xmlTable(`<w:tr>${xmlCell()}</w:tr>`, [2000], `<w:tblpPr ${attrs}/>`)).pages[0]
    ?.cells[0]?.x;

describe("DOCX floating table horizontal alignment (#2704)", () => {
  it.each([
    ["left", 0],
    ["center", 150],
    ["right", 300],
    ["outside", 300],
  ])("places tblpXSpec=%s in the margins", (spec, x) => {
    expect(place(`w:horzAnchor="margin" w:tblpXSpec="${spec}" w:tblpX="100"`)).toBe(x);
  });

  it("keeps the distance when no alignment is named", () => {
    expect(place('w:horzAnchor="margin" w:tblpX="1000"')).toBe(50);
  });
});

const top = (attrs: string) =>
  layoutRows(xmlTable(`<w:tr>${xmlCell()}</w:tr>`, [2000], `<w:tblpPr ${attrs}/>`)).pages[0]
    ?.cells[0]?.y;

describe("DOCX floating table vertical alignment (#2704)", () => {
  // One 10pt row on an 800pt page without margins.
  it.each([
    ["top", 0],
    ["center", 395],
    ["bottom", 790],
  ])("places tblpYSpec=%s in the margins", (spec, y) => {
    expect(top(`w:vertAnchor="margin" w:tblpYSpec="${spec}" w:tblpY="400"`)).toBe(y);
  });

  it("keeps the distance for text anchors and inline", () => {
    expect(top('w:vertAnchor="text" w:tblpYSpec="bottom" w:tblpY="400"')).toBe(20);
    expect(top('w:vertAnchor="margin" w:tblpYSpec="inline" w:tblpY="400"')).toBe(20);
  });
});
