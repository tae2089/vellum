import { expect, it } from "vitest";
import { parseGraphicTable } from "../../src/adapters/pptx/pptx-helpers.js";
import { pushPptxTableSpans } from "../../src/adapters/pptx/pptx-table-render.js";

it("#2879 uses a text line rectangle and offsets for a parsed plain table cell", () => {
  const table = parseGraphicTable(
    '<a:tbl><a:tblGrid><a:gridCol w="2540000"/></a:tblGrid><a:tr h="762000"><a:tc><a:txBody><a:p><a:r><a:t>A needle</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>',
    { x: 40, y: 40, width: 200, height: 60 },
  );
  if (!table) throw new Error("Table missing");
  const spans: number[][] = [];
  pushPptxTableSpans(
    table,
    (_text, x, y, w, h, _font, _row, _col, line) => {
      expect(line?.text).toBe("A needle");
      spans.push([x, y, w, h]);
    },
    (text) => text.length * 8,
  );
  expect(spans).toHaveLength(1);
  const [x, y, w, h] = spans[0] ?? [];
  expect(x).toBeCloseTo(45);
  expect(y).toBeCloseTo(45);
  expect(w).toBeCloseTo(64);
  expect(h).toBeLessThan(25);
});
