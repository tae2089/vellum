import { describe, expect, it } from "vitest";
import { parseXlsxStyles } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxCellBlock } from "../../src/adapters/xlsx/xlsx-rich-text.js";
import { layoutXlsxCellText } from "../../src/adapters/xlsx/xlsx-text-layout.js";

const styles = parseXlsxStyles(
  '<styleSheet><fonts><font><name val="Courier New"/></font><font><name val="Georgia"/></font><font><name val="맑은 고딕"/></font></fonts><cellXfs><xf fontId="0"/><xf fontId="1"/><xf fontId="2"/></cellXfs></styleSheet>',
);

function fonts(style: number, body = "<t>ab</t>") {
  const attrs = `r="A1" s="${style}" t="inlineStr"`;
  const cell = parseXlsxCellBlock(attrs, `<is>${body}</is>`, 0, 0, [], styles, false, new Map());
  const box = { x: 0, y: 0, w: 200, h: 20 };
  const layout = layoutXlsxCellText(cell, box, box, (t) => t.length * 6, '"Viewer", sans-serif');
  return layout.lines[0]?.pieces.map((p) => p.segment.font) ?? [];
}

describe("#2755 fonts of cells and runs", () => {
  it("names the cell's font with a fallback of its kind", () => {
    expect(fonts(0)[0]).toContain('"Courier New", monospace, "Viewer", sans-serif');
    expect(fonts(1)[0]).toContain('"Georgia", serif, "Viewer"');
    expect(fonts(2)[0]).toContain('"맑은 고딕", "Viewer", sans-serif');
  });
  it("uses the font of each rich text run", () => {
    const [first, second] = fonts(
      2,
      '<r><rPr><rFont val="Consolas"/></rPr><t>a</t></r><r><rPr><rFont val="Times New Roman"/></rPr><t>b</t></r>',
    );
    expect(first).toContain('"Consolas", monospace');
    expect(second).toContain('"Times New Roman", serif');
  });
});
