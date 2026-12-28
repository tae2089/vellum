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
