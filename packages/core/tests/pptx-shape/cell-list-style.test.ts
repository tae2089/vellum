import { expect, it } from "vitest";
import {
  buildPptxTableCellTextBox,
  parsePptxTableCellParagraphs,
} from "../../src/adapters/pptx/pptx-table-cell.js";
import { parseThemeColors } from "../../src/adapters/pptx/pptx-theme.js";

it("#2872 applies table lstStyle alignment, level font size, and explicit false bold", () => {
  const style =
    '<a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="2000" b="1"/></a:lvl1pPr><a:lvl2pPr algn="ctr"><a:defRPr sz="1800" b="0"/></a:lvl2pPr></a:lstStyle>';
  const xml = `<a:txBody>${style}<a:p><a:r><a:t>Inherited</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>Second</a:t></a:r></a:p><a:p><a:pPr algn="l"><a:defRPr sz="1600" b="0"/></a:pPr><a:r><a:t>Direct</a:t></a:r></a:p></a:txBody>`;
  const cell = parsePptxTableCellParagraphs(xml, parseThemeColors(""));
  const box = buildPptxTableCellTextBox(cell, 0, 0, 200, 100, 11, true, "#000000");
  expect(box.paragraphs.map((p) => [p.align, p.runs?.[0]?.fontSize, p.runs?.[0]?.bold])).toEqual([
    ["right", 20, true],
    ["center", 18, false],
    ["left", 16, false],
  ]);
});
