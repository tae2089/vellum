import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP, type DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const text = Array.from({ length: 1500 }, (_, i) => `w${i}`).join(" ");
const shaded = (pageSetup = DEFAULT_PAGE_SETUP) => {
  const doc = parsedDocx([text], { pageSetup });
  (doc.blocks[0] as DocxParagraph).shading = "#fff2cc";
  return layoutDocxDocument(doc).pages;
};

describe("#2954 boxes of a paragraph that continues", () => {
  it("covers the lines of every page", () => {
    const pages = shaded();
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.paraBoxes).toHaveLength(1);
      const [box] = page.paraBoxes ?? [];
      for (const line of page.lines) {
        expect(line.y).toBeGreaterThanOrEqual(box?.y ?? Number.NaN);
        expect(line.y + line.height).toBeLessThanOrEqual((box?.y ?? 0) + (box?.height ?? 0));
      }
    }
  });

  it("has one box for each column", () => {
    const [page] = shaded({ ...DEFAULT_PAGE_SETUP, columnCount: 2 });
    const xs = new Set(page?.lines.map((line) => line.x));
    expect(page?.paraBoxes?.map((box) => box.x)).toEqual([...xs]);
  });
});
