import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP, type DocxPageSetup } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const setup = { ...DEFAULT_PAGE_SETUP, marginLeft: 150, marginRight: 40, mirrorMargins: true };

describe("#2630 mirrored margins", () => {
  it("swaps left and right on even pages", () => {
    const lines = Array.from({ length: 120 }, (_, i) => `p${i}`);
    const { pages } = layoutDocxDocument(parsedDocx(lines, { pageSetup: setup as DocxPageSetup }));
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.slice(0, 3).map((page) => page.lines[0]?.x)).toEqual([150, 40, 150]);
  });
});
