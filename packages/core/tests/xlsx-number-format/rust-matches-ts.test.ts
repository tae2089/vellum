import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { formatXlsxNumberWithColor, formatXlsxText } from "../../src/adapters/xlsx/xlsx-format.js";
import { parseXlsxArchive } from "../xlsx-test-parse.js";
import { NUMBER_FORMAT_CODES } from "./codes.js";

// Cells are formatted in Rust; charts and conditional formats use the TS formatter. A number must
// look the same in all of them, so every format here goes through both.
const VALUES = `0 1 -1 0.5 -0.5 0.05 0.005 1.005 2.675 0.99999 9.9999 99.995 5 10 12.34 -12.34 123
1234.5 1234567.891 -1234567.891 12345678901 123456789012 1.5E+15 1E-7 0.000012345 -1E-10 59 60 61
366 9132.5 9862 40000.75 43586 43585.99999 43831.000005787 45000.123456 45366.999999 -3.25 2958465
2958466 0.041666667 1.4999999`.split(/\s+/);
const TEXTS = ["홍길동", 'a"b'];

// German, Spanish, French, Italian, Japanese, Korean, Dutch, Polish, Russian and Chinese. Only full
// names: the short ones change between versions of the language data the TS formatter asks for.
const LANGUAGE_IDS = [1031, 1034, 1036, 1040, 1041, 1042, 1043, 1045, 1049, 2052];
const LANGUAGE_CODES = LANGUAGE_IDS.flatMap((id) => [
  `[$-${id.toString(16)}]mmmm mmmmm dddd aaaa aaa`,
  `[$-${((id & 0x3ff) | 0xfc00).toString(16)}]d mmmm`,
]);

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function workbook(codes: readonly string[], date1904: boolean): Uint8Array {
  const cells = (value: (style: number) => string) => codes.map((_, i) => value(i)).join("");
  const rows = [
    ...VALUES.map((v) => cells((s) => `<c s="${s}"><v>${v}</v></c>`)),
    ...TEXTS.map((t) =>
      cells((s) => `<c s="${s}" t="inlineStr"><is><t>${escapeXml(t)}</t></is></c>`),
    ),
  ];
  const parts = {
    "xl/workbook.xml": `<workbook xmlns:r="r"><workbookPr date1904="${Number(date1904)}"/><sheets><sheet name="S" sheetId="1" r:id="r1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/styles.xml": `<styleSheet><numFmts>${codes.map((c, i) => `<numFmt numFmtId="${200 + i}" formatCode="${escapeXml(c)}"/>`).join("")}</numFmts><fonts><font/></fonts><fills><fill/></fills><borders><border/></borders><cellXfs>${codes.map((_, i) => `<xf numFmtId="${200 + i}"/>`).join("")}</cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows.map((r) => `<row>${r}</row>`).join("")}</sheetData></worksheet>`,
  };
  const encoder = new TextEncoder();
  return buildStoredZip(
    Object.entries(parts).map(([name, body]) => ({ name, data: encoder.encode(body) })),
  );
}

async function differences(codes: readonly string[], date1904: boolean): Promise<string[]> {
  const parsed = await parseXlsxArchive(workbook(codes, date1904), "formats.xlsx");
  const formats = new Map(codes.map((code, i) => [200 + i, code]));
  const out: string[] = [];
  for (const [row, raw] of [...VALUES, ...TEXTS].entries()) {
    for (const [col, code] of codes.entries()) {
      const cell = parsed.sheets[0]?.cells.get(`${row}:${col}`) as
        | { value: string; color?: string; fillText?: unknown }
        | undefined;
      const shown =
        row < VALUES.length
          ? formatXlsxNumberWithColor(raw, 200 + col, formats, date1904)
          : formatXlsxText(raw, 200 + col, formats);
      const expected = JSON.stringify([shown.text, shown.color, shown.fill]);
      const actual = JSON.stringify([cell?.value, cell?.color, cell?.fillText]);
      if (actual !== expected) out.push(`${code} of ${raw}: TS ${expected}, Rust ${actual}`);
    }
  }
  return out;
}

describe("XLSX number formats in Rust and TS (#3867)", () => {
  it.each([false, true])("show the same text, colour and fill (1904 dates: %s)", async (epoch) => {
    expect(await differences(NUMBER_FORMAT_CODES, epoch)).toEqual([]);
  });

  it("show the same month and weekday names in the language a format asks for", async () => {
    expect(await differences(LANGUAGE_CODES, false)).toEqual([]);
  });
});
