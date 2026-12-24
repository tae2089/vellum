import { describe, expect, it } from "vitest";
import {
  applyDocxParagraphEdits,
  buildStoredZip,
  crc32,
  extractDocxParagraphTexts,
  repackageDocxZip,
} from "../src/adapters/docx/docx-serializer.js";
import { listZipEntries, readZipEntryText } from "../src/adapters/office-zip.js";

const enc = new TextEncoder();

const SAMPLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Old Title</w:t></w:r></w:p>
    <w:p><w:r><w:t>Unchanged paragraph</w:t></w:r></w:p>
  </w:body>
</w:document>`;

describe("docx-serializer", () => {
  it("computes standard IEEE CRC-32 checksum", () => {
    expect(crc32(enc.encode("123456789"))).toBe(0xcbf43926);
  });

  it("extracts and updates paragraph text and inline styles while escaping XML", () => {
    expect(extractDocxParagraphTexts(SAMPLE_XML)).toEqual(["Old Title", "Unchanged paragraph"]);
    const updated = applyDocxParagraphEdits(SAMPLE_XML, [
      { index: 0, text: "New <Title> & Co.", bold: true, italic: true },
    ]);
    expect(updated).toContain('<w:pStyle w:val="Heading1"/>');
    expect(updated).toContain("<w:b/><w:i/>");
    expect(updated).toContain("New &lt;Title&gt; &amp; Co.");
    expect(updated).toContain("Unchanged paragraph");
    expect(extractDocxParagraphTexts(updated)).toEqual([
      "New <Title> & Co.",
      "Unchanged paragraph",
    ]);
  });

  it("round-trips a full OOXML DOCX archive preserving untouched entries", async () => {
    const contentTypes =
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
    const original = buildStoredZip([
      { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
      { name: "word/document.xml", data: enc.encode(SAMPLE_XML) },
    ]);

    const repackaged = await repackageDocxZip(original, [
      { index: 0, text: "안녕하세요 Vellum", bold: true },
    ]);
    const entries = listZipEntries(repackaged);
    expect(entries.map((e) => e.name)).toEqual(["[Content_Types].xml", "word/document.xml"]);

    const ctEntry = entries.find((e) => e.name === "[Content_Types].xml");
    const docEntry = entries.find((e) => e.name === "word/document.xml");
    if (!ctEntry || !docEntry) throw new Error("Missing expected ZIP entries");
    expect(await readZipEntryText(repackaged, ctEntry)).toBe(contentTypes);
    const reopenedXml = await readZipEntryText(repackaged, docEntry);
    expect(extractDocxParagraphTexts(reopenedXml)).toEqual([
      "안녕하세요 Vellum",
      "Unchanged paragraph",
    ]);
  });
});
