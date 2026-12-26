import { describe, expect, it } from "vitest";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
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

describe("Phase 52-6 — XLSX/DOCX namespace prefixes, CDATA, print pagination, and WASM parity", () => {
  it("#1451: reads namespace-prefixed XLSX (<x:worksheet>, <x:c>) and DOCX with custom document2.xml path", async () => {
    const xlsxBytes = createStoredZip([
      {
        name: "[Content_Types].xml",
        content:
          '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      },
      {
        name: "xl/workbook.xml",
        content:
          '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets><x:sheet name="Prefixed" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/sharedStrings.xml",
        content:
          '<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:si><x:t>Hello</x:t></x:si></x:sst>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content:
          '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1"><x:v>42</x:v></x:c></x:row></x:sheetData></x:worksheet>',
      },
    ]);
    const wb = await parseXlsxArchive(xlsxBytes, "prefixed.xlsx");
    expect(wb.sheets[0]?.cells.get("0:0")?.value).toBe("Hello");
    expect(wb.sheets[0]?.cells.get("0:1")?.value).toBe("42");

    const docxBytes = createStoredZip([
      {
        name: "_rels/.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document2.xml"/></Relationships>',
      },
      {
        name: "word/document2.xml",
        content:
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>CustomPath</w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const doc = await parseDocxArchive(docxBytes, "custom-path.docx");
    const first = doc.blocks[0];
    expect(first?.kind === "paragraph" && first.runs[0]?.text).toBe("CustomPath");
  });

  it("#1569: preserves literal text inside CDATA in XLSX and DOCX without stripping < or decoding &", async () => {
    const xlsxBytes = createStoredZip([
      {
        name: "xl/workbook.xml",
        content:
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="CDATA" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/sharedStrings.xml",
        content:
          '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t><![CDATA[R&D <1>]]></t></si></sst>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content:
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="str"><v><![CDATA[cd<a]]></v></c></row></sheetData></worksheet>',
      },
    ]);
    const wb = await parseXlsxArchive(xlsxBytes, "cdata.xlsx");
    expect(wb.sheets[0]?.cells.get("0:0")?.value).toBe("R&D <1>");
    expect(wb.sheets[0]?.cells.get("0:1")?.value).toBe("cd<a");

    const docxBytes = createStoredZip([
      {
        name: "word/document.xml",
        content:
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t><![CDATA[R&D <1>]]></w:t></w:r></w:p></w:body></w:document>',
      },
    ]);
    const doc = await parseDocxArchive(docxBytes, "cdata.docx");
    const first = doc.blocks[0];
    expect(first?.kind === "paragraph" && first.runs[0]?.text).toBe("R&D <1>");
  });

  it("#1711: paginates 300-row XLSX into multiple readable pages and respects manual rowBreaks & printArea", async () => {
    const rowsXml = Array.from(
      { length: 300 },
      (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c></row>`,
    ).join("");
    const longBytes = createStoredZip([
      {
        name: "xl/workbook.xml",
        content:
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Long" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData><rowBreaks count="1"><brk id="25" man="1"/></rowBreaks></worksheet>`,
      },
    ]);
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(
      {
        bytes: longBytes,
        fileName: "long.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {},
    );
    expect(info.pageCount).toBeGreaterThanOrEqual(8);
    // Manual break after row 25 splits page 0 to rows 1..25.
    const p0 = await adapter.getPageText(0);
    expect(p0.fullText).toContain("25");
    expect(p0.fullText).not.toContain("26");

    const areaBytes = createStoredZip([
      {
        name: "xl/workbook.xml",
        content:
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Area" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Area!$A$1:$B$40</definedName></definedNames></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
      },
    ]);
    const areaInfo = await adapter.load(
      {
        bytes: areaBytes,
        fileName: "area.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      },
      {},
    );
    expect(areaInfo.pageCount).toBe(1);
    adapter.dispose();
  });
});
