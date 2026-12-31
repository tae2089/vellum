import { describe, expect, it } from "vitest";
import {
  applyParagraphSpacing,
  DOCX_TWIPS_PER_PT,
} from "../src/adapters/docx/docx-paragraph-spacing.js";
import { applyDocxParagraphEdits } from "../src/adapters/docx/docx-serializer.js";

describe("DOCX OOXML paragraph spacing", () => {
  it("converts points to twips (20 twips/pt) when inserting w:spacing", () => {
    expect(DOCX_TWIPS_PER_PT).toBe(20);
    const out = applyParagraphSpacing("", 10, 6);
    expect(out).toBe('<w:pPr><w:spacing w:before="200" w:after="120"/></w:pPr>');
  });

  it("preserves existing w:line and w:lineRule attributes while updating before/after", () => {
    const pPr = '<w:pPr><w:spacing w:line="360" w:lineRule="auto" w:after="40"/></w:pPr>';
    const out = applyParagraphSpacing(pPr, 12, 8);
    expect(out).toContain('w:line="360"');
    expect(out).toContain('w:lineRule="auto"');
    expect(out).toContain('w:before="240"');
    expect(out).toContain('w:after="160"');
  });

  it("does not mutate w:pPrChange revision history", () => {
    const pPr =
      '<w:pPr><w:spacing w:after="80"/><w:pPrChange w:id="1"><w:pPr><w:spacing w:after="200"/></w:pPr></w:pPrChange></w:pPr>';
    const out = applyParagraphSpacing(pPr, 6, 12);
    expect(out).toContain('<w:spacing w:after="240" w:before="120"/>');
    expect(out).toContain(
      '<w:pPrChange w:id="1"><w:pPr><w:spacing w:after="200"/></w:pPr></w:pPrChange>',
    );
  });

  it("applies spacing edits through applyDocxParagraphEdits without losing text", () => {
    const xml = "<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>";
    const out = applyDocxParagraphEdits(xml, [
      { index: 0, text: "Hello", spacingBeforePt: 10, spacingAfterPt: 6 },
    ]);
    expect(out).toContain('<w:spacing w:before="200" w:after="120"/>');
    expect(out).toContain("<w:t>Hello</w:t>");
  });
});
