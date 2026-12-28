import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const setup = { ...DEFAULT_PAGE_SETUP, columnCount: 2, columnGap: 36, columnSeparator: true };
const middle = DEFAULT_PAGE_SETUP.widthPt / 2;
const lines = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`);

describe("#2899 column separator", () => {
  it("runs down the middle of the gap over the height of the section", () => {
    const [page] = layoutDocxDocument(parsedDocx(lines(10), { pageSetup: setup })).pages;
    const top = DEFAULT_PAGE_SETUP.marginTop;
    const bottom = Math.max(...(page?.lines ?? []).map((line) => line.y + line.height));
    expect(page?.columnRules).toEqual([{ x: middle, top, bottom }]);
  });

  it("is drawn once on every page with a filled second column", () => {
    const layout = layoutDocxDocument(parsedDocx(lines(200), { pageSetup: setup }));
    expect(layout.pages.length).toBeGreaterThan(1);
    expect(layout.pages.map((page) => page.columnRules?.length)).toEqual(layout.pages.map(() => 1));
  });

  it("stops where a continuous one-column section begins", () => {
    const doc = parsedDocx(lines(6), { pageSetup: setup });
    const [after] = parsedDocx(["after"]).blocks;
    doc.blocks.push({ kind: "sectionBreak", continuous: true, pageSetup: DEFAULT_PAGE_SETUP });
    if (after) doc.blocks.push(after);
    const [page] = layoutDocxDocument(doc).pages;
    expect(page?.columnRules).toHaveLength(1);
    expect(page?.columnRules?.[0]?.bottom).toBeLessThanOrEqual(page?.lines.at(-1)?.y ?? 0);
  });

  it("is left out without the setting or without a second column of text", () => {
    const plain = { ...setup, columnSeparator: undefined };
    expect(
      layoutDocxDocument(parsedDocx(lines(10), { pageSetup: plain })).pages[0]?.columnRules,
    ).toBeUndefined();
    expect(
      layoutDocxDocument(parsedDocx(["only"], { pageSetup: setup })).pages[0]?.columnRules,
    ).toBeUndefined();
  });
});
