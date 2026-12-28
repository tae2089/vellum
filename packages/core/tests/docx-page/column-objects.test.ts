import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP, type DocxBlock } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const table = {
  kind: "table",
  colWidths: [100],
  rows: [[{ paragraphs: parsedDocx(["cell"]).blocks, colSpan: 1 }]],
} as unknown as DocxBlock;

describe("#2901 a table above a multi-column section", () => {
  it("does not stop the section from balancing", () => {
    const doc = parsedDocx([]);
    doc.blocks.push(table, {
      kind: "sectionBreak",
      continuous: true,
      pageSetup: { ...DEFAULT_PAGE_SETUP, columnCount: 2 },
    });
    doc.blocks.push(...parsedDocx(["a", "b", "c", "d", "e", "f", "g", "h"]).blocks);
    doc.blocks.push({ kind: "sectionBreak", continuous: true, pageSetup: DEFAULT_PAGE_SETUP });
    const lines = layoutDocxDocument(doc).pages[0]?.lines ?? [];
    expect(lines.filter((line) => line.x === 54)).toHaveLength(4);
    expect(lines.filter((line) => line.x > 250)).toHaveLength(4);
  });
});
