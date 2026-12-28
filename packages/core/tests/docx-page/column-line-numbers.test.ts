import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const pageSetup = {
  ...DEFAULT_PAGE_SETUP,
  columnCount: 2,
  columnGap: 36,
  lineNumbering: { start: 1, countBy: 1, distance: 9, restart: "newPage" as const },
};
const second = 54 + (DEFAULT_PAGE_SETUP.widthPt - 108 - 36) / 2 + 36;

describe("#2929 line numbers of multi-column sections", () => {
  it("keeps each number beside its own column, balanced or not", () => {
    for (const count of [20, 45, 200]) {
      const paragraphs = Array.from({ length: count }, (_, i) => `p${i}`);
      const [page] = layoutDocxDocument(parsedDocx(paragraphs, { pageSetup })).pages;
      const columns = new Set((page?.lines ?? []).map((line) => line.columnX));
      expect([...columns]).toEqual([54, second]);
      for (const line of page?.lines ?? []) expect(line.x).toBe(line.columnX);
    }
  });
});
