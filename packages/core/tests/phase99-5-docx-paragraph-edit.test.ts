import { describe, expect, it } from "vitest";
import {
  applyStylePatchPreservingMarkup,
  patchParagraphTextInPlace,
} from "../src/adapters/docx/docx-paragraph-edit.js";
import {
  applyDocxParagraphEdits,
  buildStoredZip,
  extractDocxParagraphTexts,
  repackageDocxZip,
} from "../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";

const enc = new TextEncoder();

async function readDocXml(zipBytes: Uint8Array): Promise<string> {
  const entry = listZipEntries(zipBytes).find((e) => e.name === "word/document.xml");
  if (!entry) throw new Error("Missing word/document.xml");
  return readZipEntryText(zipBytes, entry);
}

describe("Phase 99-5 (#1470): DOCX explicit-off style override & typed break preservation", () => {
  it("replaces explicit-off bold, italic, and underline values when enabling styles", () => {
    const input =
      '<w:r><w:rPr><w:b w:val="0"/><w:i w:val="false"/><w:u w:val="none"/></w:rPr><w:t>Text</w:t></w:r>';
    const patched = applyStylePatchPreservingMarkup(input, {
      bold: true,
      italic: true,
      underline: true,
    });
    expect(patched).toContain("<w:b/>");
    expect(patched).toContain("<w:i/>");
    expect(patched).toContain('<w:u w:val="single"/>');
    expect(patched).not.toContain('w:val="0"');
    expect(patched).not.toContain('w:val="false"');
    expect(patched).not.toContain('w:val="none"');
  });

  it("handles w:val=off, non-self-closing off tags, and leaves w:bCs and w:rPrChange intact", () => {
    const input =
      '<w:r><w:rPr><w:bCs/><w:b w:val="off"></w:b><w:rPrChange w:id="1"><w:rPr><w:b w:val="0"/></w:rPr></w:rPrChange></w:rPr><w:t>한글</w:t></w:r>';
    const patched = applyStylePatchPreservingMarkup(input, { bold: true });
    expect(patched).toContain("<w:bCs/><w:b/>");
    expect(patched).toContain(
      '<w:rPrChange w:id="1"><w:rPr><w:b w:val="0"/></w:rPr></w:rPrChange>',
    );
  });

  it("preserves existing non-none underline style and drops empty w:rPr when clearing sole style", () => {
    const doubled = '<w:r><w:rPr><w:u w:val="double"/></w:rPr><w:t>Keep</w:t></w:r>';
    expect(applyStylePatchPreservingMarkup(doubled, { underline: true })).toContain(
      '<w:u w:val="double"/>',
    );
    const soleBold = "<w:r><w:rPr><w:b/></w:rPr><w:t>Plain</w:t></w:r>";
    expect(applyStylePatchPreservingMarkup(soleBold, { bold: false })).toBe(
      "<w:r><w:t>Plain</w:t></w:r>",
    );
  });

  it("overrides explicit-off bold and underline across a ZIP round-trip", async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:r><w:rPr><w:b w:val="0"/><w:u w:val="none"/></w:rPr><w:t>ToggleMe</w:t></w:r></w:p>
  </w:body>
</w:document>`;
    const zip = buildStoredZip([{ name: "word/document.xml", data: enc.encode(xml) }]);
    const saved = await readDocXml(
      await repackageDocxZip(zip, [{ index: 0, text: "ToggleMe", bold: true, underline: true }]),
    );
    expect(saved).toContain("<w:b/>");
    expect(saved).toContain('<w:u w:val="single"/>');
    expect(saved).not.toContain('w:val="0"');
    expect(saved).not.toContain('w:val="none"');
    expect(extractDocxParagraphTexts(saved)).toEqual(["ToggleMe"]);
  });

  it("preserves page and column breaks when editing before, right after, or on both sides", () => {
    const pageXml = '<w:r><w:t>Before</w:t><w:br w:type="page"/><w:t>After</w:t></w:r>';
    const afterEdit = patchParagraphTextInPlace(pageXml, "Before\nAfter", "Before\nAfter!");
    expect(afterEdit).toContain('<w:br w:type="page"/>');
    expect(afterEdit).toContain("After!");

    const rightAfterEdit = patchParagraphTextInPlace(pageXml, "Before\nAfter", "Before\n!After");
    expect(rightAfterEdit).toContain('<w:br w:type="page"/>');
    expect(rightAfterEdit).toContain("<w:t>!</w:t>");

    const bothSidesEdit = patchParagraphTextInPlace(pageXml, "Before\nAfter", "Before2\nAfter2");
    expect(bothSidesEdit).toContain('<w:br w:type="page"/>');
    expect(extractDocxParagraphTexts(`<w:p>${bothSidesEdit}</w:p>`)).toEqual(["Before2\nAfter2"]);

    const mixedXml =
      '<w:r><w:t>A</w:t><w:br w:type="page"/><w:t>B</w:t><w:br w:type="column"/><w:t>C</w:t><w:br/><w:t>D</w:t></w:r>';
    const mixedEdited = patchParagraphTextInPlace(mixedXml, "A\nB\nC\nD", "A1\nB2\nC3\nD4");
    expect(mixedEdited).toContain('<w:br w:type="page"/>');
    expect(mixedEdited).toContain('<w:br w:type="column"/>');
    expect(mixedEdited).toContain("<w:br/>");
    expect(extractDocxParagraphTexts(`<w:p>${mixedEdited}</w:p>`)).toEqual(["A1\nB2\nC3\nD4"]);
  });

  it("preserves standalone typed breaks, allows intentional removal, and combines with style override", () => {
    const standalone = '<w:r><w:br w:type="page"/></w:r>';
    const surrounded = patchParagraphTextInPlace(standalone, "\n", "Head\nTail");
    expect(surrounded).toBe('<w:r><w:t>Head</w:t><w:br w:type="page"/><w:t>Tail</w:t></w:r>');

    const docXml =
      '<w:document><w:body><w:p><w:r><w:rPr><w:b w:val="0"/><w:u w:val="none"/></w:rPr><w:t>One</w:t><w:br w:type="column"/><w:t>Two</w:t></w:r></w:p></w:body></w:document>';
    const edited = applyDocxParagraphEdits(docXml, [
      { index: 0, text: "One!\nTwo!", bold: true, underline: true },
    ]);
    expect(edited).toContain('<w:br w:type="column"/>');
    expect(edited).toContain("<w:b/>");
    expect(edited).toContain('<w:u w:val="single"/>');
    expect(extractDocxParagraphTexts(edited)).toEqual(["One!\nTwo!"]);

    const deletedBreak = applyDocxParagraphEdits(docXml, [{ index: 0, text: "OneTwo" }]);
    expect(deletedBreak).not.toContain('<w:br w:type="column"/>');
    expect(extractDocxParagraphTexts(deletedBreak)).toEqual(["OneTwo"]);
  });
});
