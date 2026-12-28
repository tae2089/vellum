import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";

/** The pieces a cell draws in a 100px box, 6px a character, with their edges. */
function pieces(code: string, body: string, attrs = 'r="A1"') {
  const styles = parseXlsxStyles(
    `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${code.replaceAll('"', "&quot;")}"/></numFmts><cellXfs><xf numFmtId="164"/></cellXfs></styleSheet>`,
  );
  const cell = parseXlsxCellBlock(attrs, body, 0, 0, [], styles, false, new Map());
  const box = { x: 0, y: 0, w: 100, h: 20 };
  const layout = layoutXlsxCellText(cell, box, box, (t) => t.length * 6, "serif");
  return {
    value: cell.value,
    source: layout.source,
    drawn: layout.lines[0]?.pieces.map((p) => [p.text, p.x, p.x + p.w]),
  };
}

describe("#2505 the fill character of a number format", () => {
  it("puts the accounting symbol at the left edge and the number at the right", () => {
    const { value, source, drawn } = pieces('_-"₩"* #,##0_-', "<v>1234567</v>");
    expect(value).toBe(source);
    expect(value).not.toContain("*");
    expect(drawn?.[0]).toEqual(["₩", 8, 14]);
    expect(drawn?.at(-1)?.[0]).toContain("1,234,567");
    expect(drawn?.at(-1)?.[2]).toBe(92);
  });
  it("repeats the character over the room that is left", () => {
    expect(pieces("**#,##0", "<v>5000</v>").drawn).toEqual([
      ["*********", 8, 62],
      ["5,000", 62, 92],
    ]);
    const text = pieces("@*.", "<is><t>Item</t></is>", 'r="A1" t="inlineStr"');
    expect(text.value).toBe("Item");
    expect(text.drawn?.[1]?.[0]).toBe("..........");
  });
});
