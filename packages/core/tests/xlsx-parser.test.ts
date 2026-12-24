import { describe, expect, it } from "vitest";
import {
  colIndexToLetters,
  parseCellRef,
  parseXlsxArchive,
} from "../src/adapters/xlsx/xlsx-parser.js";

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

describe("xlsx-parser", () => {
  it("converts Excel column indices and cell refs", () => {
    expect(colIndexToLetters(0)).toBe("A");
    expect(colIndexToLetters(25)).toBe("Z");
    expect(colIndexToLetters(26)).toBe("AA");
    expect(parseCellRef("C4")).toEqual({ row: 3, col: 2 });
    expect(parseCellRef("AA10")).toEqual({ row: 9, col: 26 });
  });

  it("parses multi-sheet Korean XLSX with shared strings, merges, formulas, and styles", async () => {
    const xlsx = buildStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="매출 요약" r:id="rId1"/><sheet name="세부 내역" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/sharedStrings.xml",
        content: `<sst><si><t>분기 보고서</t></si><si><t>항목</t></si><si><t>합계</t></si></sst>`,
      },
      {
        name: "xl/styles.xml",
        content: `<styleSheet><fonts><font/><font><b/></font></fonts><fills><fill/><fill><patternFill><fgColor rgb="FFDBEAFE"/></patternFill></fill></fills><cellXfs><xf fontId="0" fillId="0"/><xf fontId="1" fillId="1"><alignment horizontal="center"/></xf></cellXfs></styleSheet>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><cols><col min="1" max="3" width="16"/></cols><sheetData>
          <row r="1"><c r="A1" t="s" s="1"><v>0</v></c></row>
          <row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>100</v></c><c r="C2"><f>SUM(B2:B3)</f><v>300</v></c></row>
          <row r="3"><c r="A3" t="inlineStr"><is><t>추가</t></is></c><c r="B3"><v>200</v></c></row>
        </sheetData><mergeCells><mergeCell ref="A1:C1"/></mergeCells></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>2</v></c></row></sheetData></worksheet>`,
      },
    ]);

    const wb = await parseXlsxArchive(xlsx, "sales.xlsx");
    expect(wb.title).toBe("sales");
    expect(wb.sheets).toHaveLength(2);
    expect(wb.sheets.map((s) => s.name)).toEqual(["매출 요약", "세부 내역"]);

    const s1 = wb.sheets[0];
    expect(s1?.merges).toEqual([{ startRow: 0, startCol: 0, endRow: 0, endCol: 2 }]);
    expect(s1?.cells.get("0:0")?.value).toBe("분기 보고서");
    expect(s1?.cells.get("0:0")?.bold).toBe(true);
    expect(s1?.cells.get("0:0")?.fill).toBe("#dbeafe");
    expect(s1?.cells.get("0:0")?.align).toBe("center");
    expect(s1?.cells.get("1:2")?.formula).toBe("SUM(B2:B3)");
    expect(s1?.cells.get("1:2")?.value).toBe("300");
    expect(s1?.cells.get("2:0")?.value).toBe("추가");
    expect(wb.sheets[1]?.cells.get("0:0")?.value).toBe("합계");
  });

  it("preserves sequential row/cell coordinates when r attributes are omitted (#181)", async () => {
    const makeSheetZip = (sheetXml: string) =>
      buildStoredZip([
        {
          name: "xl/workbook.xml",
          content: `<workbook><sheets><sheet name="Sheet1" r:id="rId1"/></sheets></workbook>`,
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          content: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
        },
        { name: "xl/worksheets/sheet1.xml", content: sheetXml },
      ]);

    // Case 1: row r present, c r omitted
    const withRowRef = await parseXlsxArchive(
      makeSheetZip(
        `<worksheet><sheetData><row r="1"><c><v>1</v></c><c><v>2</v></c></row><row r="2"><c><v>3</v></c><c><v>4</v></c></row></sheetData></worksheet>`,
      ),
      "omit-c.xlsx",
    );
    const sWithRow = withRowRef.sheets[0];
    expect(sWithRow?.cells.get("0:0")?.value).toBe("1");
    expect(sWithRow?.cells.get("0:1")?.value).toBe("2");
    expect(sWithRow?.cells.get("1:0")?.value).toBe("3");
    expect(sWithRow?.cells.get("1:1")?.value).toBe("4");

    // Case 2: both row r and c r omitted
    const withoutRefs = await parseXlsxArchive(
      makeSheetZip(
        `<worksheet><sheetData><row><c><v>1</v></c><c><v>2</v></c></row><row><c><v>3</v></c><c><v>4</v></c></row></sheetData></worksheet>`,
      ),
      "omit-both.xlsx",
    );
    const sNoRef = withoutRefs.sheets[0];
    expect(sNoRef?.cells.get("0:0")?.value).toBe("1");
    expect(sNoRef?.cells.get("0:1")?.value).toBe("2");
    expect(sNoRef?.cells.get("1:0")?.value).toBe("3");
    expect(sNoRef?.cells.get("1:1")?.value).toBe("4");

    // Case 3: mixed explicit and omitted r
    const mixed = await parseXlsxArchive(
      makeSheetZip(
        `<worksheet><sheetData><row r="2"><c r="C2"><v>30</v></c><c><v>40</v></c></row><row><c><v>50</v></c></row></sheetData></worksheet>`,
      ),
      "mixed.xlsx",
    );
    const sMixed = mixed.sheets[0];
    expect(sMixed?.cells.get("1:2")?.value).toBe("30");
    expect(sMixed?.cells.get("1:3")?.value).toBe("40");
    expect(sMixed?.cells.get("2:0")?.value).toBe("50");
  });
});
