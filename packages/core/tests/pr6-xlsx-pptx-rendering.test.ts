import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { parseConditionalFormatting } from "../src/adapters/office-charts-omml.js";
import { PptxDocumentAdapter } from "../src/adapters/pptx/pptx-adapter.js";
import { buildPptxSlideSpans } from "../src/adapters/pptx/pptx-renderer.js";
import { layoutPptxTextBoxLines } from "../src/adapters/pptx/pptx-wrap.js";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-cf-eval.js";
import { formatXlsxNumber } from "../src/adapters/xlsx/xlsx-numfmt.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

const enc = (s: string) => new TextEncoder().encode(s);

function makeXlsxBytes(sheetXml: string, stylesXml?: string): Uint8Array {
  const files = [
    {
      name: "[Content_Types].xml",
      data: enc(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
      ),
    },
    {
      name: "xl/workbook.xml",
      data: enc(
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
    },
    { name: "xl/worksheets/sheet1.xml", data: enc(sheetXml) },
  ];
  if (stylesXml) files.push({ name: "xl/styles.xml", data: enc(stylesXml) });
  return buildStoredZip(files);
}

function makePptxBytes(slideXml: string): Uint8Array {
  return buildStoredZip([
    {
      name: "ppt/presentation.xml",
      data: enc(
        '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
      ),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: enc(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>',
      ),
    },
    { name: "ppt/slides/slide1.xml", data: enc(slideXml) },
  ]);
}

describe("PR 6 — XLSX & PPTX rendering fixes", () => {
  it("#881 formats General/@ sections, trims optional # decimals, and supports Korean weekdays", () => {
    const custom = new Map<number, string>([
      [164, "General;[Red]-General"],
      [165, 'General"명"'],
      [166, "@"],
      [167, "0.0#"],
      [168, "#,##0.##"],
      [169, "yyyy-mm-dd(aaa)"],
      [170, "yyyy-mm-dd(aaaa)"],
    ]);
    const builtin = new Map<number, string>();
    expect(formatXlsxNumber("12345", 164, custom, builtin)).toBe("12345");
    expect(formatXlsxNumber("-7", 164, custom, builtin)).toBe("-7");
    expect(formatXlsxNumber("12345", 165, custom, builtin)).toBe("12345명");
    expect(formatXlsxNumber("12345", 166, custom, builtin)).toBe("12345");
    expect(formatXlsxNumber("1.5", 167, custom, builtin)).toBe("1.5");
    expect(formatXlsxNumber("1.5", 168, custom, builtin)).toBe("1.5");
    expect(formatXlsxNumber("2", 168, custom, builtin)).toBe("2.");
    expect(formatXlsxNumber("45292", 169, custom, builtin)).toBe("2024-01-01(월)");
    expect(formatXlsxNumber("45292", 170, custom, builtin)).toBe("2024-01-01(월요일)");
  });

  it("#889 formats scientific 0E+00 without digit-mask corruption", () => {
    const custom = new Map<number, string>([
      [164, "0E+00"],
      [165, "0.0E+00"],
      [166, "0.00E+00"],
    ]);
    const builtin = new Map<number, string>();
    expect(formatXlsxNumber("123", 164, custom, builtin)).toBe("1E+02");
    expect(formatXlsxNumber("12345", 164, custom, builtin)).toBe("1E+04");
    expect(formatXlsxNumber("10000", 164, custom, builtin)).toBe("1E+04");
    expect(formatXlsxNumber("10000", 165, custom, builtin)).toBe("1.0E+04");
    expect(formatXlsxNumber("12345", 166, custom, builtin)).toBe("1.23E+04");
  });

  it("#890 formats fixed-denominator fractions once and renders whole numbers cleanly", () => {
    const custom = new Map<number, string>([
      [164, "# ?/8"],
      [165, "# ?/16"],
      [166, "?/8"],
      [167, '# ?/8" in"'],
    ]);
    const builtin = new Map<number, string>();
    expect(formatXlsxNumber("1.5", 164, custom, builtin)).toBe("1 4/8");
    expect(formatXlsxNumber("2", 164, custom, builtin)).toBe("2");
    expect(formatXlsxNumber("1.25", 165, custom, builtin)).toBe("1 4/16");
    expect(formatXlsxNumber("0.25", 166, custom, builtin)).toBe("2/8");
    expect(formatXlsxNumber("1.5", 167, custom, builtin)).toBe("1 4/8 in");
  });

  it("#891 & #892 formats fractional seconds and fixes 1900 leap-year boundary at serial 59.5", () => {
    const custom = new Map<number, string>([
      [164, "hh:mm:ss.000"],
      [165, "mm:ss.0"],
      [166, "yyyy-mm-dd hh:mm"],
    ]);
    const builtin = new Map<number, string>();
    expect(formatXlsxNumber("0.5", 164, custom, builtin)).toBe("12:00:00.000");
    expect(formatXlsxNumber("0.00015625", 164, custom, builtin)).toBe("00:00:13.500");
    expect(formatXlsxNumber("0.00015625", 165, custom, builtin)).toBe("00:13.5");

    expect(formatXlsxNumber("58.5", 166, custom, builtin)).toBe("1900-02-27 12:00");
    expect(formatXlsxNumber("59", 166, custom, builtin)).toBe("1900-02-28 00:00");
    expect(formatXlsxNumber("59.5", 166, custom, builtin)).toBe("1900-02-28 12:00");
    expect(formatXlsxNumber("61.5", 166, custom, builtin)).toBe("1900-03-01 12:00");
  });

  it("#882 handles 200,000 numeric cells in colorScale without stack overflow", () => {
    const cells = new Map();
    for (let r = 0; r < 200_000; r++) {
      cells.set(`${r}:0`, {
        row: r,
        col: 0,
        ref: `A${r + 1}`,
        value: String(r),
        rawType: "n",
        rawNumericValue: r,
      });
    }
    const sheet: XlsxSheet = {
      name: "Big",
      rows: 200_000,
      cols: 1,
      cells,
      merges: [],
      colWidths: new Map(),
      conditionalRules: [
        { sqref: "A1:A200000", type: "colorScale", colors: ["#ff0000", "#00ff00"] },
      ],
    };
    const cfMap = buildConditionalFillMap(sheet);
    expect(cfMap.get("0:0")?.bgColor).toBe("#ff0000");
    expect(cfMap.get("199999:0")?.bgColor).toBe("#00ff00");
  });

  it("#893 evaluates arithmetic and cell-ref formulas in cellIs rules and warns on unsupported ones", () => {
    const sheet: XlsxSheet = {
      name: "S",
      rows: 2,
      cols: 2,
      cells: new Map([
        ["0:0", { row: 0, col: 0, ref: "A1", value: "70", rawType: "n", rawNumericValue: 70 }],
        ["0:1", { row: 0, col: 1, ref: "B1", value: "5", rawType: "n", rawNumericValue: 5 }],
      ]),
      merges: [],
      colWidths: new Map(),
      dxfs: [{ fill: "#ff0000" }],
      conditionalRules: [
        {
          sqref: "A1",
          type: "cellIs",
          operator: "greaterThan",
          formulas: ["40+50"],
          colors: [],
          dxfId: 0,
        },
        {
          sqref: "A1",
          type: "cellIs",
          operator: "greaterThan",
          formulas: ["$B$1"],
          colors: [],
          dxfId: 0,
        },
        {
          sqref: "A1",
          type: "cellIs",
          operator: "greaterThan",
          formulas: ["UNKNOWN(1)"],
          colors: [],
          dxfId: 0,
        },
      ],
    };
    const res1 = buildConditionalFillMap({
      ...sheet,
      conditionalRules: [
        sheet.conditionalRules?.[0] as NonNullable<typeof sheet.conditionalRules>[number],
      ],
    });
    expect(res1.get("0:0")?.bgColor).toBeUndefined();
    const res2 = buildConditionalFillMap({
      ...sheet,
      conditionalRules: [
        sheet.conditionalRules?.[1] as NonNullable<typeof sheet.conditionalRules>[number],
      ],
    });
    expect(res2.get("0:0")?.bgColor).toBe("#ff0000");
    const warned: XlsxSheet = {
      ...sheet,
      warnings: [],
      conditionalRules: [
        sheet.conditionalRules?.[2] as NonNullable<typeof sheet.conditionalRules>[number],
      ],
    };
    buildConditionalFillMap(warned);
    expect(warned.warnings?.length).toBe(1);
  });

  it("#894 & #895 evaluates hidden-column references and empty cells inside 10,001-row expression ranges", async () => {
    const sheetXml =
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<cols><col min="1" max="1" hidden="1"/></cols>' +
      "<sheetData>" +
      '<row r="1"><c r="A1"><v>95</v></c></row>' +
      '<row r="2"><c r="A2"><v>5</v></c><c r="B2"><v>95</v></c></row>' +
      "</sheetData>" +
      '<conditionalFormatting sqref="B1:B10001"><cfRule type="expression" dxfId="0" priority="1"><formula>$A1&gt;90</formula></cfRule></conditionalFormatting>' +
      "</worksheet>";
    const stylesXml =
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<dxfs count="1"><dxf><fill><patternFill><bgColor rgb="FFFF0000"/></patternFill></fill></dxf></dxfs></styleSheet>';
    const wb = await parseXlsxArchive(makeXlsxBytes(sheetXml, stylesXml), "hidden.xlsx");
    const sheet = wb.sheets[0] as XlsxSheet;
    expect(sheet.cells.has("0:0")).toBe(false);
    expect(sheet.hiddenCells?.get("0:0")?.rawNumericValue).toBe(95);
    const cfMap = buildConditionalFillMap(sheet);
    expect(cfMap.get("0:1")?.bgColor?.toLowerCase()).toBe("#ff0000");
  });

  it("#896 honors fixed numeric cfvo min/max bounds in colorScale rules", () => {
    const xml =
      '<worksheet><conditionalFormatting sqref="A1:A4"><cfRule type="colorScale" priority="1">' +
      '<colorScale><cfvo type="num" val="0"/><cfvo type="num" val="100"/>' +
      '<color rgb="FFFF0000"/><color rgb="FF00FF00"/></colorScale></cfRule></conditionalFormatting></worksheet>';
    const rules = parseConditionalFormatting(xml);
    expect(rules[0]?.minValue).toBe(0);
    expect(rules[0]?.maxValue).toBe(100);
    const sheet: XlsxSheet = {
      name: "S",
      rows: 4,
      cols: 1,
      cells: new Map([
        ["0:0", { row: 0, col: 0, ref: "A1", value: "60", rawType: "n", rawNumericValue: 60 }],
        ["1:0", { row: 1, col: 0, ref: "A2", value: "40", rawType: "n", rawNumericValue: 40 }],
      ]),
      merges: [],
      colWidths: new Map(),
      conditionalRules: rules,
    };
    const cf = buildConditionalFillMap(sheet);
    expect(cf.get("0:0")?.bgColor).toBe("#669900");
    expect(cf.get("1:0")?.bgColor).toBe("#996600");
  });

  it("#965 searches wrapped Korean PPTX text without injected spaces", async () => {
    const slideXml =
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<p:cSld><p:spTree><p:sp>" +
      '<p:nvSpPr><p:cNvPr id="2" name="Box"/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="825500" cy="1270000"/></a:xfrm></p:spPr>' +
      '<p:txBody><a:bodyPr wrap="square"/><a:p><a:r><a:rPr sz="1800"/><a:t>검토결과보고서</a:t></a:r></a:p></p:txBody>' +
      "</p:sp></p:spTree></p:cSld></p:sld>";
    const adapter = new PptxDocumentAdapter();
    await adapter.load(
      {
        bytes: makePptxBytes(slideXml),
        fileName: "wrap.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      {},
    );
    expect((await adapter.getPageText(0)).fullText).toBe("검토결과보고서");
    const found = await adapter.search("검토결과보고서");
    expect(found.matches).toHaveLength(1);
    expect(found.matches[0]?.rects.length).toBeGreaterThanOrEqual(2);
  });

  it("#967 transforms search span rects for 180-degree rotated PPTX text boxes", () => {
    const slide = {
      backgroundColor: "#ffffff",
      images: [],
      tables: [],
      textBoxes: [
        {
          x: 100,
          y: 100,
          width: 300,
          height: 100,
          rot: 180,
          paragraphs: [
            {
              text: "검토결과보고서",
              fontSize: 18,
              bold: false,
              color: "#000000",
              align: "left" as const,
            },
          ],
        },
      ],
    };
    const { spans } = buildPptxSlideSpans(slide, 720, 405);
    const rect = spans[0]?.rect;
    expect(rect).toBeDefined();
    // 180-degree rotation moves top-left text around (250, 150) to bottom-right side
    expect((rect?.left ?? 0) * 720).toBeGreaterThan(250);
    expect((rect?.top ?? 0) * 405).toBeGreaterThan(150);
  });

  it("#968 & #970 separates table border color from cell fill and reads <a:fld> date cells", async () => {
    const slideXml =
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<p:cSld><p:spTree><p:graphicFrame>" +
      '<p:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="3810000" cy="1270000"/></p:xfrm>' +
      '<a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="3810000"/></a:tblGrid>' +
      '<a:tr h="1270000"><a:tc><a:txBody><a:p>' +
      '<a:fld id="{CF89B86E-B017-46C5-8883-021FF74DC3F3}" type="datetime1"><a:t>2026-12-25</a:t></a:fld>' +
      "</a:p></a:txBody>" +
      '<a:tcPr><a:lnL w="12700"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnL>' +
      '<a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:tcPr>' +
      "</a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>";
    const adapter = new PptxDocumentAdapter();
    await adapter.load(
      {
        bytes: makePptxBytes(slideXml),
        fileName: "tbl.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      {},
    );
    expect((await adapter.search("2026-12-25")).matches).toHaveLength(1);
    const { parseGraphicTable } = await import("../src/adapters/pptx/pptx-helpers.js");
    const tbl = parseGraphicTable(
      slideXml,
      { x: 100, y: 100, width: 300, height: 100 },
      new Map([["dk1", "#000000"]]),
    );
    expect(tbl?.cells?.[0]?.[0]?.fillColor?.toLowerCase()).toBe("#0000ff");
    expect(tbl?.cells?.[0]?.[0]?.borderColor?.toLowerCase()).toBe("#ff0000");
  });

  it('#972 honors wrap="none" and #974 omits hidden="1" shapes', async () => {
    const lines = layoutPptxTextBoxLines({
      x: 100,
      y: 100,
      width: 65,
      height: 100,
      noWrap: true,
      paragraphs: [
        { text: "검토결과보고서", fontSize: 18, bold: false, color: "#000000", align: "left" },
      ],
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]?.text).toBe("검토결과보고서");

    const slideXml =
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
      "<p:cSld><p:spTree>" +
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Hidden" hidden="1"/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>' +
      "<p:txBody><a:p><a:r><a:t>숨김텍스트</a:t></a:r></a:p></p:txBody></p:sp>" +
      '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Visible" hidden="0"/></p:nvSpPr>' +
      '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="1270000"/></a:xfrm></p:spPr>' +
      "<p:txBody><a:p><a:r><a:t>표시텍스트</a:t></a:r></a:p></p:txBody></p:sp>" +
      "</p:spTree></p:cSld></p:sld>";
    const adapter = new PptxDocumentAdapter();
    await adapter.load(
      {
        bytes: makePptxBytes(slideXml),
        fileName: "hidden.pptx",
        mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      },
      {},
    );
    const full = (await adapter.getPageText(0)).fullText;
    expect(full).not.toContain("숨김텍스트");
    expect(full).toContain("표시텍스트");
  });
});
