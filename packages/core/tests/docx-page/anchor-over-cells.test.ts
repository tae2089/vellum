import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxBlock, DocxTable } from "../../src/adapters/docx/docx-types.js";
import { floatingImage, parsedDocx } from "./parsed-docx.js";

const paragraphs = (words: string[]) =>
  parsedDocx(words).blocks as DocxTable["rows"][0][0]["paragraphs"];
const table = (nested: boolean): DocxBlock => {
  const inner = {
    kind: "table",
    colWidths: [200],
    rows: [[{ paragraphs: paragraphs(["in0", "in1", "in2", "in3"]), colSpan: 1 }]],
  } as unknown as DocxTable;
  const cell = nested
    ? { paragraphs: [], nestedTables: [{ before: 0, table: inner }], colSpan: 1 }
    : { paragraphs: paragraphs(["c0", "c1", "c2", "c3"]), colSpan: 1 };
  return { kind: "table", colWidths: [300], rows: [[cell]] } as unknown as DocxBlock;
};

function imageTop(nested: boolean, wrap: "square" | "none") {
  const image = floatingImage({ offset: 0 });
  if (image.kind === "image" && image.anchor) {
    image.anchor.vertical = { relative: "page", offset: 54 };
    image.anchor.wrap = wrap;
  }
  const doc = parsedDocx([]);
  doc.blocks.push(table(nested), image, ...parsedDocx(["anchor"]).blocks);
  return layoutDocxDocument(doc).pages[0]?.images[0]?.y ?? 0;
}

describe("#2931 a wrapped picture above table cells", () => {
  it("does not cover text in cells, nested ones included", () => {
    expect(imageTop(false, "square")).toBeGreaterThan(100);
    expect(imageTop(true, "square")).toBeGreaterThan(100);
  });

  it("keeps the stated position without wrapping", () => {
    expect(imageTop(false, "none")).toBe(54);
  });
});
