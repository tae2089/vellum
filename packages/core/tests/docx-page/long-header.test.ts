import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const lines = (count: number) => Array.from({ length: count }, (_, i) => `h${i}`).join("\n");

describe("#2512 header and footer taller than the page margin", () => {
  it("keeps body lines between them on every page", () => {
    const paragraphs = Array.from({ length: 80 }, (_, i) => `p${i}`);
    const layout = layoutDocxDocument(
      parsedDocx(paragraphs, { headerText: lines(8), footerText: lines(8) }),
    );
    const { marginTop, heightPt, marginBottom } = DEFAULT_PAGE_SETUP;
    const headerBottom = Math.max(16, marginTop * 0.4) + 8 * 12;
    const footerTop = heightPt - Math.max(24, marginBottom * 0.5) - 7 * 12;
    expect(layout.pages.length).toBeGreaterThan(1);
    for (const page of layout.pages) {
      expect(page.lines[0]?.y).toBeGreaterThanOrEqual(headerBottom);
      for (const line of page.lines) expect(line.y + line.height).toBeLessThanOrEqual(footerTop);
    }
  });

  it("leaves the margins alone when the header fits", () => {
    const layout = layoutDocxDocument(parsedDocx(["p"], { headerText: "one" }));
    expect(layout.pages[0]?.lines[0]?.y).toBe(DEFAULT_PAGE_SETUP.marginTop);
  });
});
