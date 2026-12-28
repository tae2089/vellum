import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { buildPptxTableCellTextBox } from "../../src/adapters/pptx/pptx-table-cell.js";

it("#2989 treats explicit cell bold and italic booleans like their numeric forms", () => {
  const xml = `<a:tbl><a:tr>${["false", "0", "true", "1"]
    .map(
      (value) =>
        `<a:tc><a:txBody><a:p><a:r><a:rPr b="${value}" i="${value}" u="none"/><a:t>Text</a:t></a:r></a:p></a:txBody></a:tc>`,
    )
    .join("")}</a:tr></a:tbl>`;
  const cells = parseGraphicTable(xml, { x: 0, y: 0, width: 400, height: 60 })?.cells?.[0] ?? [];
  expect(cells.map((c) => [c.bold, c.italic])).toEqual([
    [false, false],
    [false, false],
    [true, true],
    [true, true],
  ]);
  const runs = cells.map(
    (c, i) =>
      buildPptxTableCellTextBox(c, 0, 0, 100, 60, 20, i < 2, "#000000").paragraphs[0]?.runs?.[0],
  );
  expect(runs.map((r) => [r?.bold, Boolean(r?.italic), Boolean(r?.underline)])).toEqual([
    [false, false, false],
    [false, false, false],
    [true, true, false],
    [true, true, false],
  ]);
});
