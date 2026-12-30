import { buildStoredZip } from "../../src/adapters/docx/docx-serializer.js";
import { XLSX_MAX_SHEETS } from "../../src/adapters/office-limits.js";
import type { XlsxParseLimitOptions } from "../../src/adapters/xlsx/xlsx-caps.js";

const enc = new TextEncoder();

export interface XlsxParitySample {
  id: string;
  fileName: string;
  bytes: Uint8Array;
}

export interface XlsxErrorSample {
  id: string;
  fileName: string;
  bytes: Uint8Array;
  expectedCode: "DOCUMENT_OPEN_FAILED";
  limitOptions?: XlsxParseLimitOptions;
}

function zipXml(entries: Record<string, string | Uint8Array>): Uint8Array {
  return buildStoredZip(
    Object.entries(entries).map(([name, body]) => ({
      name,
      data: typeof body === "string" ? enc.encode(body) : body,
    })),
  );
}

const MIN_PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function baseWorkbookXml(
  sheets: Array<{ name: string; sheetId: number; rId: string; state?: string }>,
  extra = "",
): string {
  const tags = sheets
    .map(
      (s) =>
        `<sheet name="${s.name}" sheetId="${s.sheetId}" r:id="${s.rId}"${s.state ? ` state="${s.state}"` : ""}/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${extra}<sheets>${tags}</sheets></workbook>`;
}

function baseRelsXml(
  rels: Array<{ id: string; target: string; type?: string; mode?: string }>,
): string {
  const items = rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type ?? "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"}" Target="${r.target}"${r.mode ? ` TargetMode="${r.mode}"` : ""}/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
}

/** 1. Cells, styles, rich shared strings, and number/date formats. */
function buildCellsStylesNumfmt(): XlsxParitySample {
  const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd"/></numFmts>
    <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="12"/><color rgb="FF1E3A8A"/><name val="Calibri"/></font></fonts>
    <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFEF08A"/></patternFill></fill></fills>
    <borders count="2"><border/><border><left style="thin"><color rgb="FF334155"/></left><bottom style="medium"><color rgb="FF0F172A"/></bottom></border></borders>
    <cellXfs count="4">
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
      <xf numFmtId="164" fontId="1" fillId="2" borderId="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" wrapText="1"/></xf>
      <xf numFmtId="10" fontId="0" fillId="0" borderId="0"/>
      <xf numFmtId="165" fontId="0" fillId="0" borderId="0"/>
    </cellXfs>
  </styleSheet>`;
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2">
    <si><t>매출 합계</t></si>
    <si><r><rPr><b/></rPr><t>Bold</t></r><r><t> Text</t></r></si>
  </sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1">
      <c r="A1" t="s" s="1"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="inlineStr"><is><t>Inline</t></is></c>
    </row>
    <row r="2">
      <c r="A2" s="1"><v>12345.678</v></c>
      <c r="B2" s="2"><v>0.425</v></c>
      <c r="C2" s="3"><v>45658</v></c>
      <c r="D2" t="b"><v>1</v></c>
      <c r="E2"><f>SUM(A2:A2)</f><v>12345.678</v></c>
    </row>
  </sheetData></worksheet>`;
  return {
    id: "cells-styles-numfmt",
    fileName: "cells-styles-numfmt.xlsx",
    bytes: zipXml({
      "xl/workbook.xml": baseWorkbookXml([{ name: "Summary", sheetId: 1, rId: "rId1" }]),
      "xl/_rels/workbook.xml.rels": baseRelsXml([{ id: "rId1", target: "worksheets/sheet1.xml" }]),
      "xl/styles.xml": styles,
      "xl/sharedStrings.xml": sharedStrings,
      "xl/worksheets/sheet1.xml": sheet1,
    }),
  };
}

/** 2. Merges, hidden rows/columns/sheets, and custom row/col sizes. */
function buildMergesHidden(): XlsxParitySample {
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <sheetViews><sheetView workbookViewId="0" showGridLines="0" showZeros="0"/></sheetViews>
    <cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="10" hidden="1"/></cols>
    <sheetData>
      <row r="1" ht="28" customHeight="1"><c r="A1" t="inlineStr"><is><t>Merged Header</t></is></c><c r="B1" t="inlineStr"><is><t>HiddenCol</t></is></c></row>
      <row r="2" hidden="1"><c r="A2" t="inlineStr"><is><t>HiddenRow</t></is></c></row>
      <row r="3"><c r="A3"><v>99</v></c><c r="C3"><v>0</v></c></row>
    </sheetData>
    <mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells>
  </worksheet>`;
  return {
    id: "merges-hidden",
    fileName: "merges-hidden.xlsx",
    bytes: zipXml({
      "xl/workbook.xml": baseWorkbookXml([
        { name: "Visible", sheetId: 1, rId: "rId1" },
        { name: "Secret", sheetId: 2, rId: "rId2", state: "hidden" },
      ]),
      "xl/_rels/workbook.xml.rels": baseRelsXml([
        { id: "rId1", target: "worksheets/sheet1.xml" },
        { id: "rId2", target: "worksheets/sheet2.xml" },
      ]),
      "xl/worksheets/sheet1.xml": sheet1,
      "xl/worksheets/sheet2.xml":
        '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>',
    }),
  };
}

/** 3. Conditional formatting, tables, and print settings. */
function buildCfTablesPrint(): XlsxParitySample {
  const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <dxfs count="1"><dxf><fill><patternFill patternType="solid"><bgColor rgb="FFFEE2E2"/></patternFill></fill></dxf></dxfs>
  </styleSheet>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
    <sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1" t="inlineStr"><is><t>Score</t></is></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Alpha</t></is></c><c r="B2"><v>85</v></c></row>
      <row r="3"><c r="A3" t="inlineStr"><is><t>Beta</t></is></c><c r="B3"><v>40</v></c></row>
    </sheetData>
    <conditionalFormatting sqref="B2:B3">
      <cfRule type="cellIs" dxfId="0" priority="1" operator="greaterThan"><formula>50</formula></cfRule>
      <cfRule type="dataBar" priority="2"><dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF2563EB"/></dataBar></cfRule>
    </conditionalFormatting>
    <printOptions headings="1" gridLines="1"/>
    <pageSetup orientation="landscape" pageOrder="overThenDown"/>
    <rowBreaks count="1" manualBreakCount="1"><brk id="2" man="1"/></rowBreaks>
    <colBreaks count="1" manualBreakCount="1"><brk id="1" man="1"/></colBreaks>
    <tableParts count="1"><tablePart r:id="rIdTbl1"/></tableParts>
  </worksheet>`;
  const table1 = `<?xml version="1.0" encoding="UTF-8"?><table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" id="1" name="Scores" displayName="Scores" ref="A1:B3" totalsRowShown="0">
    <tableColumns count="2"><tableColumn id="1" name="Item"/><tableColumn id="2" name="Score"/></tableColumns>
    <tableStyleInfo name="TableStyleMedium2" showFirstColumn="1" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>
  </table>`;
  return {
    id: "cf-tables-print",
    fileName: "cf-tables-print.xlsx",
    bytes: zipXml({
      "xl/workbook.xml": baseWorkbookXml(
        [{ name: "Report", sheetId: 1, rId: "rId1" }],
        '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Report!$A$1:$B$3</definedName><definedName name="_xlnm.Print_Titles" localSheetId="0">Report!$1:$1</definedName></definedNames>',
      ),
      "xl/_rels/workbook.xml.rels": baseRelsXml([{ id: "rId1", target: "worksheets/sheet1.xml" }]),
      "xl/styles.xml": styles,
      "xl/worksheets/sheet1.xml": sheet1,
      "xl/worksheets/_rels/sheet1.xml.rels": baseRelsXml([
        {
          id: "rIdTbl1",
          target: "../tables/table1.xml",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/table",
        },
      ]),
      "xl/tables/table1.xml": table1,
    }),
  };
}

/** 4. Hyperlinks (external, internal, formula) and cell comments. */
function buildLinksComments(): XlsxParitySample {
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
    <sheetData>
      <row r="1">
        <c r="A1" t="inlineStr"><is><t>Docs</t></is></c>
        <c r="B1" t="inlineStr"><is><t>Jump</t></is></c>
        <c r="C1" t="str"><f>HYPERLINK("https://example.org/spec","Spec")</f><v>Spec</v></c>
      </row>
    </sheetData>
    <hyperlinks>
      <hyperlink ref="A1" r:id="rIdLink1" tooltip="Open docs"/>
      <hyperlink ref="B1" location="Target!A1"/>
    </hyperlinks>
  </worksheet>`;
  const comments1 = `<?xml version="1.0" encoding="UTF-8"?><comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
    <authors><author>Reviewer</author></authors>
    <commentList><comment ref="A1" authorId="0"><text><t>Check link target</t></text></comment></commentList>
  </comments>`;
  return {
    id: "links-comments",
    fileName: "links-comments.xlsx",
    bytes: zipXml({
      "xl/workbook.xml": baseWorkbookXml([
        { name: "Main", sheetId: 1, rId: "rId1" },
        { name: "Target", sheetId: 2, rId: "rId2" },
      ]),
      "xl/_rels/workbook.xml.rels": baseRelsXml([
        { id: "rId1", target: "worksheets/sheet1.xml" },
        { id: "rId2", target: "worksheets/sheet2.xml" },
      ]),
      "xl/worksheets/sheet1.xml": sheet1,
      "xl/worksheets/sheet2.xml":
        '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Dest</t></is></c></row></sheetData></worksheet>',
      "xl/worksheets/_rels/sheet1.xml.rels": baseRelsXml([
        {
          id: "rIdLink1",
          target: "https://example.org/docs",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
          mode: "External",
        },
        {
          id: "rIdCmt1",
          target: "../comments1.xml",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments",
        },
      ]),
      "xl/comments1.xml": comments1,
    }),
  };
}

/** 5. Embedded image, chart, and sparkline. */
function buildMediaChartSparkline(): XlsxParitySample {
  const sheet1 = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main" xmlns:xm="http://schemas.microsoft.com/office/excel/2006/main">
    <sheetData>
      <row r="1"><c r="A1"><v>10</v></c><c r="B1"><v>25</v></c><c r="C1"><v>18</v></c></row>
    </sheetData>
    <drawing r:id="rIdDraw1"/>
    <extLst><ext uri="{05C60535-1F16-4fd2-B633-F4F36F0B64E0}"><x14:sparklineGroups>
      <x14:sparklineGroup type="line"><x14:colorSeries rgb="FF2563EB"/><x14:sparklines><x14:sparkline><xm:f>Visuals!A1:C1</xm:f><xm:sqref>D1</xm:sqref></x14:sparkline></x14:sparklines></x14:sparklineGroup>
    </x14:sparklineGroups></ext></extLst>
  </worksheet>`;
  const drawing1 = `<?xml version="1.0" encoding="UTF-8"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
    <xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:pic><xdr:blipFill><a:blip r:embed="rIdImg1"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:twoCellAnchor>
    <xdr:twoCellAnchor><xdr:from><xdr:col>3</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>2</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>7</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>8</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>
  </xdr:wsDr>`;
  const chart1 = `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="2"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>25</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  return {
    id: "media-chart-sparkline",
    fileName: "media-chart-sparkline.xlsx",
    bytes: zipXml({
      "xl/workbook.xml": baseWorkbookXml([{ name: "Visuals", sheetId: 1, rId: "rId1" }]),
      "xl/_rels/workbook.xml.rels": baseRelsXml([{ id: "rId1", target: "worksheets/sheet1.xml" }]),
      "xl/worksheets/sheet1.xml": sheet1,
      "xl/worksheets/_rels/sheet1.xml.rels": baseRelsXml([
        {
          id: "rIdDraw1",
          target: "../drawings/drawing1.xml",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing",
        },
      ]),
      "xl/drawings/drawing1.xml": drawing1,
      "xl/drawings/_rels/drawing1.xml.rels": baseRelsXml([
        {
          id: "rIdImg1",
          target: "../media/image1.png",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
        },
        {
          id: "rIdChart1",
          target: "../charts/chart1.xml",
          type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart",
        },
      ]),
      "xl/media/image1.png": MIN_PNG_1X1,
      "xl/charts/chart1.xml": chart1,
    }),
  };
}

export function buildXlsxParityCorpus(): XlsxParitySample[] {
  return [
    buildCellsStylesNumfmt(),
    buildMergesHidden(),
    buildCfTablesPrint(),
    buildLinksComments(),
    buildMediaChartSparkline(),
  ];
}

export function buildXlsxErrorCorpus(): XlsxErrorSample[] {
  const tooManySheets = Array.from({ length: XLSX_MAX_SHEETS + 1 }, (_, i) => ({
    name: `S${i + 1}`,
    sheetId: i + 1,
    rId: `rId${i + 1}`,
  }));
  return [
    {
      id: "invalid-zip",
      fileName: "invalid.xlsx",
      bytes: enc.encode("not-a-zip-archive"),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "truncated-zip",
      fileName: "truncated.xlsx",
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "too-many-sheets",
      fileName: "too-many-sheets.xlsx",
      bytes: zipXml({ "xl/workbook.xml": baseWorkbookXml(tooManySheets) }),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "cell-out-of-bounds",
      fileName: "oob-cell.xlsx",
      bytes: zipXml({
        "xl/workbook.xml": baseWorkbookXml([{ name: "Bad", sheetId: 1, rId: "rId1" }]),
        "xl/_rels/workbook.xml.rels": baseRelsXml([
          { id: "rId1", target: "worksheets/sheet1.xml" },
        ]),
        "xl/worksheets/sheet1.xml":
          '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1048577"><c r="A1048577"><v>1</v></c></row></sheetData></worksheet>',
      }),
      expectedCode: "DOCUMENT_OPEN_FAILED",
    },
    {
      id: "char-budget-exceeded",
      fileName: "char-budget.xlsx",
      bytes: buildCellsStylesNumfmt().bytes,
      expectedCode: "DOCUMENT_OPEN_FAILED",
      limitOptions: { maxTotalCellChars: 4 },
    },
  ];
}

export function buildIsoDateCellWorkbook(
  date1904: boolean,
  styles: string,
  cells: readonly string[],
) {
  const rows = cells
    .map((cell, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="d"><v>${cell}</v></c></row>`)
    .join("");
  return zipXml({
    "xl/workbook.xml": baseWorkbookXml(
      [{ name: "Dates", sheetId: 1, rId: "rId1" }],
      `<workbookPr date1904="${date1904 ? 1 : 0}"/>`,
    ),
    "xl/_rels/workbook.xml.rels": baseRelsXml([{ id: "rId1", target: "worksheets/sheet1.xml" }]),
    "xl/styles.xml": styles,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
  });
}
