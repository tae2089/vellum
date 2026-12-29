import { describe, expect, it } from "vitest";
import { dropDeletedContent } from "../../src/adapters/docx/docx-table/deleted-content.js";

const paragraph = (mark: string, text: string) =>
  `<w:p><w:pPr><w:rPr>${mark}</w:rPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const body = (xml: string) => dropDeletedContent(`<w:body>${xml}</w:body>`);
const count = (xml: string) => xml.match(/<w:p[ >]/g)?.length;

describe("DOCX hidden paragraph marks (#2659)", () => {
  it("joins the paragraph with the next one", () => {
    const out = body(paragraph("<w:vanish/>", "a") + paragraph("", "b"));
    expect(count(out)).toBe(1);
    expect(out).toContain("<w:t>a</w:t>");
    expect(out).toContain("<w:t>b</w:t>");
  });

  it("keeps paragraphs whose mark is shown, and hidden runs", () => {
    const shown = paragraph('<w:vanish w:val="0"/>', "a") + paragraph("", "b");
    expect(count(body(shown))).toBe(2);
    const run = "<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>x</w:t></w:r></w:p>";
    expect(count(body(run + run))).toBe(2);
  });
});
