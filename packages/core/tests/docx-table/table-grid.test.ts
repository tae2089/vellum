import { describe, expect, it } from "vitest";
import { moveGutterToTop } from "../../src/adapters/docx/docx-table/gutter.js";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import type { DocxPageSetup } from "../../src/adapters/docx/docx-types.js";

/** Heights and tops of two 10pt lines in one cell under a 40pt grid. */
function laid(settings: string) {
  const setup = {
    widthPt: 500,
    heightPt: 800,
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    linePitch: 40,
  } as DocxPageSetup;
  moveGutterToTop(settings, [setup]);
  const table = parseDocxTable("<w:tbl><w:tr><w:tc><w:p/><w:p/></w:tc></w:tr></w:tbl>", () => [
    {
      kind: "paragraph",
      runs: [],
      headingLevel: null,
      align: "left",
      indentLeft: 0,
      spaceBefore: 0,
      spaceAfter: 0,
    },
  ]);
  const lines: Array<[number, number]> = [];
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: 400,
    marginTop: 0,
    bottomLimit: 800,
    getY: () => 0,
    setY: () => {},
    newPage: () => {},
    pushCell: () => {},
    pageSetup: () => setup,
    recordLines: (found) => lines.push(...found.map((l): [number, number] => [l.y, l.height])),
    layoutParagraph: (_para, x, y, width) => ({
      lines: [{ x, y, width, height: 10, align: "left", runs: [] }],
      totalHeight: 10,
    }),
  });
  return lines;
}

describe("DOCX document grid in table cells (#3427)", () => {
  it("gives each line a whole row with adjustLineHeightInTable", () => {
    const on = laid("<w:settings><w:compat><w:adjustLineHeightInTable/></w:compat></w:settings>");
    expect(on.map(([, height]) => height)).toEqual([40, 40]);
    expect((on[1]?.[0] ?? 0) - (on[0]?.[0] ?? 0)).toBe(40);
  });

  it("leaves cells alone without it", () => {
    for (const settings of [
      "<w:settings/>",
      '<w:compat><w:adjustLineHeightInTable w:val="0"/></w:compat>',
    ])
      expect(laid(settings).map(([, height]) => height < 40)).toEqual([true, true]);
  });
});
