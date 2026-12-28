import { expect, test } from "vitest";
import { parseGraphicTable } from "../src/adapters/pptx/pptx-helpers.js";
import {
  pushPptxTableSpans,
  resolvePptxTableGeometry,
} from "../src/adapters/pptx/pptx-table-render.js";

test("PPTX cell wraps into multiple searchable lines and offsets the next row #2437", () => {
  const row = (s: string) =>
    `<a:tr h="304800"><a:tc><a:txBody><a:p><a:r><a:t>${s}</a:t></a:r></a:p></a:txBody></a:tc></a:tr>`;
  const table = parseGraphicTable(
    `<a:tbl>${row("이 칸은 글이 길어서 행이 저절로 늘어나야 합니다")}${row("Next")}</a:tbl>`,
    { x: 40, y: 40, width: 80, height: 48 },
  );
  if (!table) throw new Error("Missing table");
  const { rowHs, rowYs } = resolvePptxTableGeometry(table);
  expect(rowHs[0]).toBeGreaterThan(24);
  expect(rowYs[1]).toBe(40 + rowHs[0]);
  const spans: { text: string; y: number }[] = [];
  pushPptxTableSpans(table, (text, _x, y) => spans.push({ text, y }));
  expect(spans.length).toBeGreaterThan(2);
  expect(spans.at(-1)?.text).toBe("Next");
  expect(spans.at(-2)?.y).toBeGreaterThan(64);
  // Text starts inside the default 5pt cell margin (#2879).
  expect(spans.at(-1)?.y).toBeCloseTo((rowYs[1] ?? 0) + 5);
});
