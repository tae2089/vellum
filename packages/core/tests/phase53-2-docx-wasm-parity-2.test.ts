import { describe, expect, it } from "vitest";
import { DEFAULT_OOXML_WASM_THRESHOLD_BYTES } from "../src/worker/office-wasm-bridge.js";
import { parseDocxArchive } from "./docx-test-parse.js";

function createStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const body = enc.encode(entry.content);
    const lfh = new Uint8Array(30 + nameBytes.length + body.length);
    const lfhView = new DataView(lfh.buffer);
    lfhView.setUint32(0, 0x04034b50, true);
    lfhView.setUint16(4, 20, true);
    lfhView.setUint32(18, body.length, true);
    lfhView.setUint32(22, body.length, true);
    lfhView.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    lfh.set(body, 30 + nameBytes.length);
    localParts.push(lfh);
    const cd = new Uint8Array(46 + nameBytes.length);
    const cdView = new DataView(cd.buffer);
    cdView.setUint32(0, 0x02014b50, true);
    cdView.setUint32(20, body.length, true);
    cdView.setUint32(24, body.length, true);
    cdView.setUint16(28, nameBytes.length, true);
    cdView.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);
    offset += lfh.length;
  }
  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, cdSize, true);
  eocdView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

describe("Phase 53-2 — DOCX Rust WASM parity Part 2 (#1177, #1522, #1551, #1552, #1553, #1556, #1568)", () => {
  const pad = " ".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES + 256);

  it("#1177, #1551, #1553, #1556, #1568: parses rich tables and OMML fractions via Rust WASM", async () => {
    const docXml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
      <w:body>
        <w:tbl>
          <w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="2000"/></w:tblGrid>
          <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/><w:shd w:fill="FF0000"/></w:tcPr><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>HEAD</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
        <w:p><m:oMath><m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f></m:oMath></w:p>
        ${pad}
      </w:body>
    </w:document>`;
    const doc = await parseDocxArchive(
      createStoredZip([{ name: "word/document.xml", content: docXml }]),
      "rich-large.docx",
    );
    const tbl = doc.blocks.find((b) => b.kind === "table");
    expect(tbl?.kind === "table" && tbl.colWidths).toEqual([50, 100]);
    expect(tbl?.kind === "table" && tbl.rows[0]?.[0]?.colSpan).toBe(2);
    expect(tbl?.kind === "table" && tbl.rows[0]?.[0]?.shading?.toLowerCase()).toBe("#ff0000");
    const mathPara = doc.blocks.find(
      (b) => b.kind === "paragraph" && b.runs.some((r) => r.text.includes("/")),
    );
    expect(mathPara?.kind === "paragraph" && mathPara.runs.map((r) => r.text).join("")).toContain(
      "a/b",
    );
  });
});
