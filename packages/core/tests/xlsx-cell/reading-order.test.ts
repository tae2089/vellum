import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { drawXlsxTextLayout } from "../../src/adapters/xlsx/xlsx-text-draw.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";

const box = { x: 0, y: 0, w: 200, h: 20 };

function drawn(order: number, body: string) {
  const styles = parseXlsxStyles(
    `<styleSheet><cellXfs><xf><alignment readingOrder="${order}"/></xf></cellXfs></styleSheet>`,
  );
  const cell = parseXlsxCellBlock(
    'r="A1" t="inlineStr"',
    `<is>${body}</is>`,
    0,
    0,
    [],
    styles,
    false,
    new Map(),
  );
  const layout = layoutXlsxCellText(cell, box, box, (t) => t.length * 6, "serif");
  const out: { text: string; x: number; direction: string }[] = [];
  const ctx = {
    direction: "inherit",
    save() {},
    beginPath() {},
    rect() {},
    clip() {},
    restore() {},
    fillText(text: string, x: number) {
      out.push({ text, x, direction: this.direction });
    },
  };
  drawXlsxTextLayout(ctx as unknown as CanvasRenderingContext2D, cell, layout, "#000", undefined);
  return out;
}

describe("#2941 right-to-left reading order", () => {
  const rich = "<r><rPr><b/></rPr><t>first </t></r><r><t>second</t></r>";

  it("draws the text as a right-to-left paragraph", () => {
    expect(drawn(2, "<t>RTL (abc)!</t>")[0]?.direction).toBe("rtl");
  });
  it("places the first run of rich text on the right", () => {
    const [first, second] = drawn(2, rich);
    expect(first.x).toBeGreaterThan(second.x);
  });
  it("leaves left-to-right and context order alone", () => {
    for (const order of [0, 1]) {
      const [first, second] = drawn(order, rich);
      expect(first.direction).toBe("inherit");
      expect(first.x).toBeLessThan(second.x);
    }
  });
});
