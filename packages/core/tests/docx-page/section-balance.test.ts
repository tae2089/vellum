import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "./parsed-docx.js";

const texts = (count: number) => Array.from({ length: count }, (_, i) => `row${i}`);

/** A two-column document; `left` counts what starts in the first column. */
function columns(count: number, setup: Record<string, unknown> = {}, shading = false) {
  const doc = parsedDocx(texts(count));
  doc.pageSetup = { ...doc.pageSetup, columnCount: 2, columnGap: 20, ...setup };
  const [first] = doc.blocks;
  if (shading && first?.kind === "paragraph") first.shading = "#dbeafe";
  return split(layoutDocxDocument(doc).pages);
}

function split(pages: ReturnType<typeof layoutDocxDocument>["pages"]) {
  const lines = pages[0]?.lines ?? [];
  const cells = pages[0]?.cells ?? [];
  const items = cells.length ? cells : lines;
  const first = Math.min(...items.map((item) => item.x));
  const left = items.filter((item) => item.x < first + 1).length;
  return { pages: pages.length, left, right: items.length - left };
}

const unequal = {
  columns: [
    { width: 150, space: 20 },
    { width: 280, space: 0 },
  ],
};

describe("#3410 columns of unequal width", () => {
  it("shares columns of unequal width", () => {
    const { pages, left, right } = columns(20, unequal);
    expect(pages).toBe(1);
    expect(left).toBeGreaterThan(5);
    expect(right).toBeGreaterThan(5);
  });

  // Plain columns are balanced as before, and one column is not touched.
  it("leaves plain columns and single-column documents as they were", () => {
    expect(columns(8)).toEqual({ pages: 1, left: 4, right: 4 });
    const single = layoutDocxDocument(parsedDocx(texts(8))).pages;
    expect(single[0]?.lines.map((line) => line.x)).toEqual(Array(8).fill(single[0]?.lines[0]?.x));
  });
});

describe("#3716 last page of a section longer than a page", () => {
  it("shares its columns", () => {
    const doc = parsedDocx(texts(100));
    doc.pageSetup = { ...doc.pageSetup, columnCount: 2, columnGap: 20, ...unequal };
    const pages = layoutDocxDocument(doc).pages;
    expect(pages.length).toBeGreaterThan(1);
    const { left, right } = split(pages.slice(-1));
    expect(left).toBeGreaterThan(0);
    expect(Math.abs(left - right)).toBeLessThanOrEqual(2);
    // Nothing is lost or pushed further.
    expect(pages.flatMap((page) => page.lines)).toHaveLength(100);
  });
});
