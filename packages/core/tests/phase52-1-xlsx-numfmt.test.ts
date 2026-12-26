import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-format.js";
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

function buildXlsx(
  sheetXml: string,
  stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs><xf/></cellXfs></styleSheet>`,
): Uint8Array {
  return createStoredZip([
    {
      name: "[Content_Types].xml",
      content:
        '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>',
    },
    {
      name: "xl/workbook.xml",
      content:
        '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content:
        '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/worksheets/sheet1.xml", content: sheetXml },
  ]);
}

describe("Phase 52-1 — XLSX number/date/time/fraction/rounding/builtin formats", () => {
  it("#1235: rounds decimal numbers half-up without binary float drift", () => {
    const custom = new Map<number, string>([
      [164, "0.00"],
      [165, "0.0"],
      [166, "#,##0.00"],
    ]);
    expect(formatXlsxNumber("2.675", 2, custom)).toBe("2.68");
    expect(formatXlsxNumber("2.675", 164, custom)).toBe("2.68");
    expect(formatXlsxNumber("2.674", 164, custom)).toBe("2.67");
    expect(formatXlsxNumber("2.676", 164, custom)).toBe("2.68");
    expect(formatXlsxNumber("-2.675", 164, custom)).toBe("-2.68");
    expect(formatXlsxNumber("1.005", 164, custom)).toBe("1.01");
    expect(formatXlsxNumber("-1.005", 164, custom)).toBe("-1.01");
    expect(formatXlsxNumber("2.55", 165, custom)).toBe("2.6");
    expect(formatXlsxNumber("2.54", 165, custom)).toBe("2.5");
    expect(formatXlsxNumber("1234.675", 166, custom)).toBe("1,234.68");
    expect(formatXlsxNumber("9.995", 164, custom)).toBe("10.00");
  });

  it("#1236: handles standalone seconds and elapsed time units with fractional seconds", () => {
    const custom = new Map<number, string>([
      [164, "ss.000"],
      [165, "mm:ss.000"],
      [166, "[h]:mm:ss.000"],
      [167, "[h]"],
      [168, "[m]"],
      [169, "[s]"],
      [170, "[h]:mm"],
    ]);
    expect(formatXlsxNumber("0.00015625", 164, custom)).toBe("13.500");
    expect(formatXlsxNumber("0.00015625", 165, custom)).toBe("00:13.500");
    expect(formatXlsxNumber("0.00015625", 166, custom)).toBe("0:00:13.500");
    expect(formatXlsxNumber("1.5", 167, custom)).toBe("36");
    expect(formatXlsxNumber("1.5", 168, custom)).toBe("2160");
    expect(formatXlsxNumber("0.00015625", 169, custom)).toBe("14");
    expect(formatXlsxNumber("1.5", 170, custom)).toBe("36:00");
  });

  it("#1237: built-in scientific and fraction numFmtIds (11, 12, 13) match custom codes", () => {
    const custom = new Map<number, string>([
      [164, "0.00E+00"],
      [165, "# ?/?"],
      [166, "# ??/??"],
    ]);
    expect(formatXlsxNumber("12345", 11, custom)).toBe(formatXlsxNumber("12345", 164, custom));
    expect(formatXlsxNumber("12345", 11, custom)).toBe("1.23E+04");
    expect(formatXlsxNumber("1.5", 12, custom)).toBe(formatXlsxNumber("1.5", 165, custom));
    expect(formatXlsxNumber("1.5", 12, custom)).toBe("1 1/2");
    expect(formatXlsxNumber("1.25", 13, custom)).toBe(formatXlsxNumber("1.25", 166, custom));
    expect(formatXlsxNumber("1.25", 13, custom)).toBe("1 1/4");
  });

  it("#1238: preserves optional # decimals and thousands commas in percentage formats", () => {
    const custom = new Map<number, string>([
      [164, "0.##%"],
      [165, "0.00%"],
      [166, "#,##0%"],
    ]);
    expect(formatXlsxNumber("0.125", 164, custom)).toBe("12.5%");
    expect(formatXlsxNumber("0.125", 165, custom)).toBe("12.50%");
    expect(formatXlsxNumber("12.5", 166, custom)).toBe("1,250%");
    expect(formatXlsxNumber("0.125", 9, custom)).toBe("13%");
    expect(formatXlsxNumber("0.125", 10, custom)).toBe("12.50%");
  });

  it("#1457: preserves negative sign in conditional formats while keeping 2-section behavior", () => {
    const custom = new Map<number, string>([
      [164, '[>=1000]#,##0,"K";0'],
      [165, "[<0]0;0"],
      [166, "[<0]-0;0"],
      [167, "#,##0;(#,##0)"],
    ]);
    expect(formatXlsxNumber("-5", 164, custom)).toBe("-5");
    expect(formatXlsxNumber("1500", 164, custom)).toBe("2K");
    expect(formatXlsxNumber("-5", 165, custom)).toBe("-5");
    expect(formatXlsxNumber("-5", 166, custom)).toBe("-5");
    expect(formatXlsxNumber("-5", 167, custom)).toBe("(5)");
  });

  it("#1458: formats built-in 5-8/27-36/48/50-58, accounting zero, # blank, aaa/aaaa, ?, mmmmm, 오전/오후", () => {
    const custom = new Map<number, string>([
      [164, '_-* "-"??_-'],
      [165, "#"],
      [166, "#,###"],
      [167, "aaa"],
      [168, "aaaa"],
      [169, "0.0?"],
      [170, "0.??"],
      [171, "mmmmm"],
      [172, "오전/오후 h:mm"],
    ]);
    expect(formatXlsxNumber("45292.75", 5, custom)).toBe("$45,293");
    expect(formatXlsxNumber("-45292.75", 6, custom)).toBe("($45,293)");
    expect(formatXlsxNumber("45292.75", 7, custom)).toBe("$45,292.75");
    expect(formatXlsxNumber("-45292.75", 8, custom)).toBe("($45,292.75)");
    expect(formatXlsxNumber("45292.75", 48, custom)).toMatch(/E\+\d+/);
    for (const id of [27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) {
      const out = formatXlsxNumber("45292.75", id, custom);
      expect(out, `numFmtId ${id}`).not.toBe("45292.75");
      expect(out.length, `numFmtId ${id}`).toBeGreaterThan(0);
    }
    expect(formatXlsxNumber("0", 164, custom)).toBe("-");
    expect(formatXlsxNumber("0", 165, custom)).toBe("");
    expect(formatXlsxNumber("0", 166, custom)).toBe("");
    // 45292 = 2024-01-01 (Monday)
    expect(formatXlsxNumber("45292", 167, custom)).toBe("월");
    expect(formatXlsxNumber("45292", 168, custom)).toBe("월요일");
    expect(formatXlsxNumber("1.25", 169, custom)).toBe("1.25");
    expect(formatXlsxNumber("1.5", 170, custom)).toBe("1.5");
    expect(formatXlsxNumber("45292", 171, custom)).toBe("J");
    expect(formatXlsxNumber("0.75", 172, custom)).toBe("오후 6:00");
    expect(formatXlsxNumber("0.25", 172, custom)).toBe("오전 6:00");
  });

  it('#1458: parses ISO date cell t="d" and applies cell numFmt', async () => {
    const stylesXml = `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <numFmts><numFmt numFmtId="164" formatCode='yyyy"년" m"월" d"일"'/></numFmts>
      <fonts><font/></fonts><fills><fill/></fills><borders><border/></borders>
      <cellXfs>
        <xf numFmtId="0"/>
        <xf numFmtId="164"/>
      </cellXfs>
    </styleSheet>`;
    const sheetXml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1">
        <c r="A1" t="d" s="0"><v>2024-01-05T00:00:00</v></c>
        <c r="B1" t="d" s="1"><v>2024-01-05T00:00:00</v></c>
      </row>
    </sheetData></worksheet>`;
    const wb = await parseXlsxArchive(buildXlsx(sheetXml, stylesXml), "phase52-1.xlsx");
    const sheet = wb.sheets[0];
    expect(sheet?.cells.get("0:0")?.value).toBe("2024-01-05");
    expect(sheet?.cells.get("0:1")?.value).toBe("2024년 1월 5일");
  });
});
