import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { markDocGrid, snapToGrid } from "../../src/adapters/docx/docx-page/doc-grid.js";
import { DEFAULT_PAGE_SETUP } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

const gridded = (attrs: string) => {
  const section = {
    pageSetup: { ...DEFAULT_PAGE_SETUP },
    sectPrXml: `<w:docGrid ${attrs}/>`,
  };
  markDocGrid([section]);
  return section.pageSetup;
};

describe("#2478 document grid line pitch", () => {
  it("rounds line heights up to the grid", () => {
    expect(snapToGrid(16, gridded('w:type="lines" w:linePitch="560"'))).toBe(28);
    expect(snapToGrid(40, gridded('w:type="linesAndChars" w:linePitch="560"'))).toBe(56);
    expect(snapToGrid(30, gridded('w:type="lines" w:linePitch="560"'))).toBe(28);
    expect(snapToGrid(16, gridded('w:linePitch="560"'))).toBe(16);
  });

  it("multiplies rows by the line spacing and leaves exact heights alone", () => {
    const setup = gridded('w:type="lines" w:linePitch="360"');
    const oneAndHalf = snapToGrid(21, setup, { line: 360, rule: "auto" });
    expect(oneAndHalf).toBe(27);
    expect(snapToGrid(oneAndHalf, setup, { line: 360, rule: "auto" })).toBe(27);
    expect(snapToGrid(22, setup, { line: 440, rule: "exact" })).toBe(22);
  });

  it("spaces body lines by the grid", () => {
    const pageSetup = gridded('w:type="lines" w:linePitch="560"');
    const doc = parsedDocx(["a", "b"], { pageSetup });
    for (const block of doc.blocks) if (block.kind === "paragraph") block.spaceAfter = 0;
    const [a, b] = layoutDocxDocument(doc).pages[0]?.lines ?? [];
    expect((b?.y ?? 0) - (a?.y ?? 0)).toBe(28);
  });
});
