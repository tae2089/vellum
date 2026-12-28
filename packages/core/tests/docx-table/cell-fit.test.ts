import { describe, expect, it } from "vitest";
import { layoutDocxTable } from "../../src/adapters/docx/docx-table-layout.js";
import { parseDocxTable } from "../../src/adapters/docx/docx-table-parser.js";
import { DEFAULT_RUN_STYLE, type DocxParagraph } from "../../src/adapters/docx/docx-types.js";

/** Widths offered to the paragraph layout and the run scale of a 100pt cell holding 250pt text. */
function laid(tcPr: string) {
  const paragraph: DocxParagraph = {
    kind: "paragraph",
    runs: [{ text: "a", style: { ...DEFAULT_RUN_STYLE } }],
    headingLevel: null,
    align: "left",
    indentLeft: 0,
    spaceBefore: 0,
    spaceAfter: 0,
  };
  const table = parseDocxTable(
    `<w:tbl><w:tblGrid><w:gridCol w:w="2240"/></w:tblGrid><w:tr><w:tc><w:tcPr>${tcPr}</w:tcPr><w:p/></w:tc></w:tr></w:tbl>`,
    () => [paragraph],
  );
  const widths: number[] = [];
  let scale: number | undefined;
  layoutDocxTable(table, {
    startX: 0,
    contentWidth: 400,
    marginTop: 0,
    bottomLimit: 800,
    getY: () => 0,
    setY: () => {},
    newPage: () => {},
    pushCell: () => {},
    recordLines: () => {},
    layoutParagraph: (para, x, y, width) => {
      widths.push(width);
      scale = para.runs[0]?.style.charScalePct;
      const text = (250 * (scale ?? 100)) / 100;
      const run = { text: "a", x: 0, width: Math.min(text, width), style: DEFAULT_RUN_STYLE };
      const count = Math.ceil(text / width);
      return {
        lines: Array.from({ length: count }, (_, i) => ({
          x,
          y: y + i * 10,
          width: run.width,
          height: 10,
          align: "left" as const,
          runs: [run],
        })),
        totalHeight: count * 10,
      };
    },
  });
  return { last: widths.at(-1), scale };
}

describe("DOCX cell noWrap and tcFitText (#2479)", () => {
  it("wraps at the cell width by default", () => {
    expect(laid("")).toEqual({ last: 100, scale: undefined });
  });

  it("does not wrap a noWrap cell", () => {
    expect(laid("<w:noWrap/>").last).toBeGreaterThan(1000);
    expect(laid('<w:noWrap w:val="0"/>').last).toBe(100);
  });

  it("squeezes the characters of a tcFitText cell into one line", () => {
    const { scale } = laid("<w:tcFitText/>");
    expect(scale).toBe(40);
  });
});
