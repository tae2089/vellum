import { describe, expect, it } from "vitest";
import { OfficeDocumentAdapter } from "../src/adapters/office-adapter.js";
import { VellumEngine } from "../src/engine.js";

const encoder = new TextEncoder();

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const dataBytes = encoder.encode(file.content);

    const local = new Uint8Array(30 + nameBytes.length + dataBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(dataBytes, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("OfficeDocumentAdapter", () => {
  it("loads Korean HWPX zip archives and supports text extraction and search", async () => {
    const hwpxBytes = buildStoredZip([
      {
        name: "Contents/section0.xml",
        content:
          "<hs:sec><hp:p><hp:run><hp:t>Vellum 한글 보고서 &amp; 요약</hp:t></hp:run></hp:p><hp:tbl><hp:tr><hp:tc><hp:p><hp:t>항목</hp:t></hp:p></hp:tc><hp:tc><hp:p><hp:t>2026</hp:t></hp:p></hp:tc></hp:tr></hp:tbl></hs:sec>",
      },
    ]);

    const engine = new VellumEngine();
    const file = new File([hwpxBytes], "report.hwpx", { type: "application/haansofthwpx" });
    const info = await engine.load(file);

    expect(info.pageCount).toBe(1);
    expect(info.title).toBe("report.hwpx");

    const text = await engine.getPageText(0);
    expect(text.fullText).toContain("Vellum 한글 보고서 & 요약");
    expect(text.fullText).toContain("항목 | 2026");

    const search = await engine.search("보고서");
    expect(search.matches).toHaveLength(1);
    expect(search.matches[0]?.pageIndex).toBe(0);
    engine.dispose();
  });

  it("loads DOCX zip archives with headings and paginates blocks", async () => {
    const paragraphs = Array.from(
      { length: 30 },
      (_, idx) => `<w:p><w:r><w:t>Line ${idx} token</w:t></w:r></w:p>`,
    ).join("");
    const docxBytes = buildStoredZip([
      {
        name: "word/document.xml",
        content: `<w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Architecture Spec</w:t></w:r></w:p>${paragraphs}</w:body></w:document>`,
      },
    ]);

    const adapter = new OfficeDocumentAdapter();
    const info = await adapter.load(
      {
        bytes: docxBytes,
        fileName: "spec.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      {},
    );

    expect(info.pageCount).toBe(2);
    const page1 = await adapter.getPageText(0);
    const page2 = await adapter.getPageText(1);
    expect(page1.fullText).toContain("Architecture Spec");
    expect(page2.fullText).toContain("Line 29 token");

    const regexSearch = await adapter.search("Line 2\\d token", { regex: true });
    expect(regexSearch.matches.length).toBeGreaterThanOrEqual(1);
    adapter.dispose();
  });
});
