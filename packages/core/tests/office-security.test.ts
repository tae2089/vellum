import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { matchTagBlocks } from "../src/adapters/docx/docx-xml.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";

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

describe("Office parser safety budgets & depth guards (#226)", () => {
  it("rejects XLSX with row index exceeding Excel limit", async () => {
    const zip = createStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="S1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData><row r="9999999"><c r="A9999999"><v>1</v></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(parseXlsxArchive(zip, "bomb.xlsx")).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
  });

  it("parses large Excel-range merge metadata without expanding cells (#298) and rejects out-of-bounds refs", async () => {
    const validZip = createStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="S1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><mergeCells><mergeCell ref="A1:Z5000"/></mergeCells><sheetData/></worksheet>`,
      },
    ]);
    const parsed = await parseXlsxArchive(validZip, "large-merge.xlsx");
    expect(parsed.sheets[0]?.merges).toHaveLength(1);

    const oobZip = createStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="S1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><mergeCells><mergeCell ref="A1:Z2000000"/></mergeCells><sheetData/></worksheet>`,
      },
    ]);
    await expect(parseXlsxArchive(oobZip, "merge-bomb.xlsx")).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
  });

  it("rejects DOCX with excessive table gridSpan", async () => {
    const zip = createStoredZip([
      {
        name: "word/document.xml",
        content: `<w:document><w:body><w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="5000"/></w:tcPr><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
      },
    ]);
    await expect(parseDocxArchive(zip, "gridspan-bomb.docx")).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
  });

  it("rejects deeply nested XML tags to prevent O(N^2) hangs", () => {
    const depth = 160;
    const xml = `${"<w:p>".repeat(depth)}x${"</w:p>".repeat(depth)}`;
    expect(() => matchTagBlocks(xml, "w:p")).toThrow(/nesting depth/i);
  });
});
