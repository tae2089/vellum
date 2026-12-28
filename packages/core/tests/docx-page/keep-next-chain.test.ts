import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import type { DocxParagraph } from "../../src/adapters/docx/docx-types.js";
import { parsedDocx } from "./parsed-docx.js";

describe("#2506 a keepNext chain", () => {
  it("moves to the next page as a whole", () => {
    // Only two of the chain would fit under 42 lines of body text on the first page.
    const body = Array.from({ length: 42 }, (_, i) => `p${i}`);
    const doc = parsedDocx([...body, "k1", "k2", "k3", "end"]);
    for (const i of [42, 43, 44]) (doc.blocks[i] as DocxParagraph).keepNext = true;
    const pages = layoutDocxDocument(doc).pages;
    expect(pages).toHaveLength(2);
    expect(pages[1]?.fullText.split("\n")).toEqual(["k1", "k2", "k3", "end"]);
  });
});
