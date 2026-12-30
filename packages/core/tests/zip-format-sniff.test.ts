import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { markHeaderContent } from "../src/adapters/docx/docx-page/header-rich.js";
import { parseChartNumFmt } from "../src/adapters/office-chart-meta.js";
import { isHmlXmlMagic, sniffZipDocumentKind } from "../src/adapters/zip-format-sniff.js";
import { createDefaultAdapters } from "../src/default-adapters.js";

function makeStoredZip(entryNames: readonly string[], useDataDescriptor = false): Uint8Array {
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const name of entryNames) {
    const nameBytes = new TextEncoder().encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(6, useDataDescriptor ? 0x08 : 0x00, true);
    lv.setUint32(18, 0, true);
    lv.setUint32(22, 0, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entryNames.length, true);
  ev.setUint16(10, entryNames.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

describe("zip-format-sniff and structural XML scanning", () => {
  it("sniffs docx/xlsx/pptx/hwpx from ZIP central directory even with data descriptor flags", () => {
    expect(
      sniffZipDocumentKind(makeStoredZip(["[Content_Types].xml", "word/document.xml"], true)),
    ).toBe("docx");
    expect(sniffZipDocumentKind(makeStoredZip(["xl/workbook.xml"], true))).toBe("xlsx");
    expect(sniffZipDocumentKind(makeStoredZip(["ppt/presentation.xml"], true))).toBe("pptx");
    expect(sniffZipDocumentKind(makeStoredZip(["Contents/header.xml"], true))).toBe("hwpx");
    expect(sniffZipDocumentKind(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull();
  });

  it("detects HML documents with optional BOM, XML declaration, and leading comment", () => {
    const hml = new TextEncoder().encode(
      '\uFEFF<?xml version="1.0" encoding="UTF-8"?><!-- sample --><HWPML Version="2.9"></HWPML>',
    );
    expect(isHmlXmlMagic(hml)).toBe(true);
    expect(isHmlXmlMagic(new TextEncoder().encode("<html><body></body></html>"))).toBe(false);
  });

  it("routes extensionless octet-stream buffers in createDefaultAdapters()", () => {
    const adapters = createDefaultAdapters();
    const hwpBytes = new Uint8Array(readFileSync(resolve("tests/fixtures/korean-sample.hwp")));
    const matchedHwp = adapters.find((a) => a.canHandle("application/octet-stream", "", hwpBytes));
    expect(matchedHwp?.id).toBe("hwp-wasm");

    const docxZip = makeStoredZip(["word/document.xml"], true);
    const matchedDocx = adapters.find((a) => a.canHandle("application/octet-stream", "", docxZip));
    expect(matchedDocx?.id).toBe("docx-rich");
  });

  it("parses reordered/single-quoted XML attributes in chart numFmt and DOCX header marks", () => {
    expect(parseChartNumFmt("<c:numFmt sourceLinked='0' formatCode='$#,##0.00'/>")).toBe(
      "$#,##0.00",
    );

    const marked = markHeaderContent(
      "<w:p><w:r><w:rPr><w:b/><w:color w:themeColor='accent1' w:val='112233'/><w:sz w:val='24'/></w:rPr><w:t>Hello</w:t></w:r></w:p>",
    );
    expect(marked).toContain("\uE0051;;;112233;12\uE006");
  });
});
