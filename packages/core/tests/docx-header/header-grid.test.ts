import { describe, expect, it } from "vitest";
import { extractHeaderFooterEntry } from "../../src/adapters/docx/docx-header-footer.js";
import { layoutDocxDocument } from "../../src/adapters/docx/docx-layout.js";
import { parsedDocx } from "../docx-page/parsed-docx.js";

const p = (text: string, pPr = "") => `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;

function pitchOf(paragraphs: string, styles = "") {
  const entry = extractHeaderFooterEntry(paragraphs, styles);
  const doc = parsedDocx(["body"], { headers: { defaultText: entry.text } });
  (doc.pageSetup as { linePitch?: number }).linePitch = 40;
  const [first, second] = layoutDocxDocument(doc).pages[0]?.headerFooter ?? [];
  return (second?.y ?? 0) - (first?.y ?? 0);
}

describe("DOCX header lines on the document grid #3427", () => {
  it("takes a grid row per line", () => {
    expect(pitchOf(p("one") + p("two"))).toBe(40);
  });

  it("keeps the usual height for a paragraph or style off the grid", () => {
    const off = '<w:pPr><w:snapToGrid w:val="0"/></w:pPr>';
    expect(pitchOf(p("one", off) + p("two", off))).toBeCloseTo(9 * 1.15);
    const styled = '<w:pPr><w:pStyle w:val="Header"/></w:pPr>';
    const styles = `<w:styles><w:style w:styleId="Header">${off}</w:style></w:styles>`;
    expect(pitchOf(p("one", styled) + p("two", styled), styles)).toBeCloseTo(9 * 1.15);
  });
});
