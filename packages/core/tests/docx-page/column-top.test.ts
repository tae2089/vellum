import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

describe("#2902 spacing at the top of a balanced column", () => {
  it("starts every column at the same height with an even split", () => {
    const doc = parsedDocx(["a", "b", "c", "d", "e", "f"], {
      pageSetup: { ...DEFAULT_PAGE_SETUP, columnCount: 3 },
    });
    for (const block of doc.blocks) if (block.kind === "paragraph") block.spaceAfter = 20;
    const lines = layoutDocxDocument(doc).pages[0]?.lines ?? [];
    const columns = [...new Set(lines.map((line) => line.x))].map((x) =>
      lines.filter((line) => line.x === x),
    );
    expect(columns.map((column) => column.length)).toEqual([2, 2, 2]);
    expect(new Set(columns.map((column) => column[0]?.y))).toEqual(
      new Set([DEFAULT_PAGE_SETUP.marginTop]),
    );
  });
});
