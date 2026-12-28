import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { extractShapeFromRun } from "../../src/adapters/docx/docx-notes.js";
import { parsedDocx } from "./parsed-docx.js";

describe("#2595 text box text", () => {
  it("joins the page text and spans after the body", () => {
    const doc = parsedDocx(["Body"]);
    const shape = extractShapeFromRun(
      '<wps:wsp><wps:spPr><a:xfrm><a:ext cx="2540000" cy="1270000"/></a:xfrm></wps:spPr><wps:txbx><w:txbxContent><w:p><w:r><w:t>Boxed word</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>',
    );
    if (shape) doc.blocks.push(shape);
    const [page] = layoutDocxDocument(doc).pages;
    expect(page?.fullText).toBe("Body\nBoxed word");
    for (const span of page?.spans ?? [])
      expect(page?.fullText.slice(span.charStart, span.charEnd)).toBe(span.text);
    expect(page?.spans.at(-1)?.text).toBe("Boxed word");
  });
});
