import { describe, expect, it } from "vitest";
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
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("XlsxDocumentAdapter", () => {
  it("loads multi-sheet XLSX via VellumEngine with outline tabs, text extraction, and search", async () => {
    const xlsx = buildStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="요약" r:id="r1"/><sheet name="상세" r:id="r2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/sharedStrings.xml",
        content: `<sst><si><t>매출 합계</t></si><si><t>2026년 1분기</t></si></sst>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><f>SUM(B2:B3)</f><v>4500</v></c></row></sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>1</v></c></row></sheetData></worksheet>`,
      },
    ]);

    const engine = new VellumEngine();
    const info = await engine.load(
      new File([xlsx], "report.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );

    expect(info.pageCount).toBe(2);
    expect(info.outline.map((o) => [o.title, o.pageIndex])).toEqual([
      ["요약", 0],
      ["상세", 1],
    ]);

    const page0Text = await engine.getPageText(0);
    expect(page0Text.fullText).toContain("매출 합계");
    expect(page0Text.fullText).toContain("4500");

    const hits = await engine.search("\\d{4}년", { regex: true });
    expect(hits.matches).toHaveLength(1);
    expect(hits.matches[0]?.pageIndex).toBe(1);

    engine.dispose();
  });
});
