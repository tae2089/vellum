import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const two = { ...DEFAULT_PAGE_SETUP, columnCount: 2, columnGap: 36 };
function lay(setup = two) {
  const doc = parsedDocx(["first"], { pageSetup: two });
  doc.blocks.push({ kind: "sectionBreak", pageSetup: setup, sectionType: "nextColumn" });
  doc.blocks.push(...parsedDocx(["second"]).blocks);
  return layoutDocxDocument(doc).pages;
}

describe("#2829 a section that starts in the next column", () => {
  it("continues beside the previous section on the same page", () => {
    const pages = lay();
    expect(pages).toHaveLength(1);
    const [first, second] = pages[0]?.lines ?? [];
    expect(second?.y).toBe(first?.y);
    expect(second?.x).toBeGreaterThan(300);
  });

  it("starts a page when the columns differ", () => {
    expect(lay({ ...two, columnCount: 1 })).toHaveLength(2);
  });
});
