import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP, type DocxBlock } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const table = {
  kind: "table",
  colWidths: [100],
  rows: [1, 2].map((n) => [{ paragraphs: parsedDocx([`cell${n}`]).blocks, colSpan: 1 }]),
} as unknown as DocxBlock;

describe("#2901 a table inside a multi-column section", () => {
  it("is balanced with the text as one piece", () => {
    const doc = parsedDocx(["a", "b"], {
      pageSetup: { ...DEFAULT_PAGE_SETUP, columnCount: 2 },
    });
    doc.blocks.push(table, ...parsedDocx(["c", "d", "e", "f"]).blocks);
    const [page] = layoutDocxDocument(doc).pages;
    const left = (page?.lines ?? []).filter((line) => line.x === 54);
    const right = (page?.lines ?? []).filter((line) => line.x > 250);
    expect(right.length).toBeGreaterThan(2);
    expect(left.length).toBeGreaterThan(1);
    // The table stays in the first column here, and its spans stay on its cells.
    for (const cell of page?.cells ?? []) {
      const [line] = cell.lines;
      const span = page?.spans.find((s) => s.text === line?.runs[0]?.text);
      expect((span?.rect.top ?? 0) * (page?.height ?? 0)).toBeCloseTo(line?.y ?? 0, 0);
      expect(line?.y).toBeGreaterThanOrEqual(cell.y - 0.5);
    }
  });
});
