import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const narrowWide = {
  ...DEFAULT_PAGE_SETUP,
  columnCount: 2,
  columns: [
    { width: 100, space: 36 },
    { width: 315, space: 0 },
  ],
};
const right = DEFAULT_PAGE_SETUP.marginLeft + 136;
const words = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => `w${from + i}`).join(" ");

describe("#2900 unequal column widths", () => {
  it("wraps each column to its own width, also when a paragraph crosses columns", () => {
    const layout = layoutDocxDocument(
      parsedDocx([words(0, 600), words(600, 600)], { pageSetup: narrowWide }),
    );
    const lines = layout.pages[0]?.lines ?? [];
    const first = lines.filter((line) => line.x === DEFAULT_PAGE_SETUP.marginLeft);
    const second = lines.filter((line) => line.x === right);
    expect(first.length + second.length).toBe(lines.length);
    const widest = (list: typeof lines) =>
      Math.max(...list.flatMap((line) => line.runs.map((run) => run.x + run.width)));
    expect(widest(first)).toBeLessThanOrEqual(100);
    expect(widest(second)).toBeGreaterThan(200);
    expect(widest(second)).toBeLessThanOrEqual(315);
    // No word is lost or repeated when the remainder is wrapped again.
    const text = layout.pages.map((page) => page.fullText).join(" ");
    expect(text.split(/\s+/).filter(Boolean)).toEqual(words(0, 1200).split(" "));
  });

  it("wraps a narrow column again after a page break from the wide one", () => {
    const layout = layoutDocxDocument(parsedDocx([words(0, 3000)], { pageSetup: narrowWide }));
    for (const line of layout.pages[1]?.lines ?? []) {
      const limit = line.x === DEFAULT_PAGE_SETUP.marginLeft ? 100 : 315;
      for (const run of line.runs) expect(run.x + run.width).toBeLessThanOrEqual(limit);
    }
    expect(layout.pages.length).toBeGreaterThan(1);
  });
});
