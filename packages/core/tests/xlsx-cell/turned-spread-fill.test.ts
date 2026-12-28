import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";

function laid(alignment: string, numFmt = "General", body = "<v>5000</v>", attrs = 'r="A1"') {
  const styles = parseXlsxStyles(
    `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${numFmt}"/></numFmts><cellXfs><xf numFmtId="164"><alignment ${alignment}/></xf></cellXfs></styleSheet>`,
  );
  const cell = parseXlsxCellBlock(attrs, body, 0, 0, [], styles, false, new Map());
  const box = { x: 0, y: 0, w: 100, h: 100 };
  return layoutXlsxCellText(cell, box, box, (t) => t.length * 6, "serif");
}
const text = "<is><t>ABC</t></is>";
const inline = 'r="A1" t="inlineStr"';

describe("#3478 turned and stacked cells", () => {
  it("fills a turned line along its length, about the middle of the cell", () => {
    const { lines, spin } = laid('textRotation="45"', "**0");
    const pieces = lines[0]?.pieces ?? [];
    expect(pieces[0]?.text.startsWith("***")).toBe(true);
    expect(pieces.at(-1)?.text).toBe("5000");
    const [left, right] = [pieces[0]?.x ?? 0, (pieces.at(-1)?.x ?? 0) + (pieces.at(-1)?.w ?? 0)];
    expect(right - left).toBeGreaterThan(100);
    expect(left + right).toBeCloseTo(0, 0);
    expect(spin?.x).toBeCloseTo(50, 0);
  });

  it("leaves a turned cell without a fill as it was", () => {
    expect(laid('textRotation="45"').lines[0]?.pieces.map((p) => p.text)).toEqual(["5000"]);
  });

  it("spreads a distributed stack from the top to the bottom", () => {
    const ys = (vertical: string) =>
      laid(`textRotation="255"${vertical}`, "General", text, inline).lines.map((l) => l.y);
    const spread = ys(' vertical="distributed"');
    expect(spread[0]).toBeLessThan(15);
    expect(spread.at(-1)).toBeGreaterThan(85);
    const plain = ys("");
    expect((plain[1] ?? 0) - (plain[0] ?? 0)).toBeLessThan(20);
    expect(plain.at(-1)).toBeGreaterThan(80);
  });

  it("puts a distributed turned block in the middle, not at the bottom", () => {
    const middle = laid('textRotation="45" vertical="distributed"', "General", text, inline);
    expect(middle.spin?.y).toBeCloseTo(50, 0);
    expect(laid('textRotation="45"', "General", text, inline).spin?.y).toBeGreaterThan(60);
  });
});

describe("#3756 distributed text in turned cells", () => {
  const span = (alignment: string) => {
    const pieces =
      laid(alignment, "General", "<is><t>가나다</t></is>", inline).lines[0]?.pieces ?? [];
    const last = pieces.at(-1);
    return (last ? last.x + last.w : 0) - (pieces[0]?.x ?? 0);
  };

  it("spreads along a 45 degree line", () => {
    expect(span('textRotation="45" horizontal="distributed"')).toBeGreaterThan(80);
    expect(span('textRotation="45"')).toBeLessThan(40);
  });

  it("spreads along a quarter turned line for either distributed alignment", () => {
    expect(span('textRotation="90" vertical="distributed"')).toBeGreaterThan(60);
    expect(span('textRotation="90" horizontal="distributed"')).toBeGreaterThan(60);
    expect(span('textRotation="90"')).toBeLessThan(40);
  });
});
