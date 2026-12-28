import { describe, expect, it } from "vitest";
import { dropDeletedContent } from "../../src/adapters/docx/docx-table/deleted-content.js";

const paragraph = (pPr: string, text: string) => `<w:p>${pPr}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const styled = (rest = "") => `<w:pPr><w:pStyle w:val="Hide"/>${rest}</w:pPr>`;
const byStyle = (pPr: string) => pPr.includes('w:val="Hide"');
const body = (pPr: string) =>
  `<w:body>${paragraph(pPr, "First")}${paragraph("", "Second")}</w:body>`;
const count = (xml: string) => xml.match(/<w:p[\s>]/g)?.length;

describe("DOCX paragraph mark hidden by its style (#3373)", () => {
  it("joins the paragraph to the next, with or without run properties of its own", () => {
    for (const pPr of [styled(), styled("<w:rPr/>"), styled("<w:rPr><w:b/></w:rPr>")]) {
      const out = dropDeletedContent(body(pPr), byStyle);
      expect(count(out)).toBe(1);
      expect(out).toContain("First");
      expect(out).toContain("Second");
    }
  });

  it("lets the mark's own setting win and leaves other paragraphs apart", () => {
    const shown = body(styled('<w:rPr><w:vanish w:val="0"/></w:rPr>'));
    expect(dropDeletedContent(shown, byStyle)).toBe(shown);
    const other = body('<w:pPr><w:pStyle w:val="Other"/></w:pPr>');
    expect(dropDeletedContent(other, byStyle)).toBe(other);
    expect(dropDeletedContent(body(styled()))).toBe(body(styled()));
  });
});
