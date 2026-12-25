import { describe, expect, it } from "vitest";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const enc = new TextEncoder();

function makeXlsx(files: Record<string, string>): Uint8Array {
  return buildStoredZip(
    Object.entries(files).map(([name, body]) => ({ name, data: enc.encode(body) })),
  );
}

function makeFakeCanvas() {
  const calls: Array<{
    fn: string;
    args: unknown[];
    fillStyle?: string;
    font?: string;
    clipW?: number;
  }> = [];
  let lastRectW = 0;
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textBaseline: "middle",
    textAlign: "left",
    save: () => {},
    restore: () => {},
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    setLineDash: () => {},
    rect: (_x: number, _y: number, w: number) => {
      lastRectW = w;
    },
    clip: () => calls.push({ fn: "clip", args: [], clipW: lastRectW }),
    fill: () => calls.push({ fn: "fill", args: [], fillStyle: ctx.fillStyle }),
    stroke: () => calls.push({ fn: "stroke", args: [] }),
    fillRect: (...args: unknown[]) =>
      calls.push({ fn: "fillRect", args, fillStyle: ctx.fillStyle }),
    strokeRect: (...args: unknown[]) => calls.push({ fn: "strokeRect", args }),
    fillText: (...args: unknown[]) =>
      calls.push({ fn: "fillText", args, fillStyle: ctx.fillStyle, font: ctx.font }),
  };
  const canvas = {
    style: { width: "", height: "" },
    width: 0,
    height: 0,
    getContext: () => ctx,
  } as unknown as HTMLCanvasElement;
  return { canvas, calls };
}

describe("Batch 20: XLSX CF/charts, wide col ranges, XML quotes, merged bounds, black fill, font styles & cell budget", () => {
  it("#522: renders colorScale, dataBar, and embedded bar chart (with fallback on missing chart)", async () => {
    const xlsx = makeXlsx({
      "xl/workbook.xml": `<workbook><sheets><sheet name="S1" sheetId="1" r:id="r1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships><Relationship Id="rd" Target="../drawings/drawing1.xml"/></Relationships>`,
      "xl/drawings/_rels/drawing1.xml.rels": `<Relationships><Relationship Id="rc1" Target="../charts/chart1.xml"/></Relationships>`,
      "xl/drawings/drawing1.xml": `<xdr:wsDr>
        <xdr:twoCellAnchor>
          <xdr:from><xdr:col>0</xdr:col><xdr:row>4</xdr:row></xdr:from>
          <xdr:to><xdr:col>4</xdr:col><xdr:row>12</xdr:row></xdr:to>
          <c:chart r:id="rc1"/>
        </xdr:twoCellAnchor>
        <xdr:twoCellAnchor>
          <xdr:from><xdr:col>5</xdr:col><xdr:row>4</xdr:row></xdr:from>
          <xdr:to><xdr:col>8</xdr:col><xdr:row>12</xdr:row></xdr:to>
          <c:chart r:id="rcMissing"/>
        </xdr:twoCellAnchor>
      </xdr:wsDr>`,
      "xl/charts/chart1.xml": `<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>QSales</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:cat><c:strLit><c:pt idx="0"><c:v>A</c:v></c:pt></c:strLit></c:cat><c:val><c:numLit><c:pt idx="0"><c:v>40</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
        <row r="1"><c r="A1"><v>10</v></c></row>
        <row r="2"><c r="A2"><v>50</v></c></row>
        <row r="3"><c r="A3"><v>100</v></c></row>
      </sheetData>
      <conditionalFormatting sqref="A1:A3">
        <cfRule type="colorScale"><colorScale><color rgb="FFFF0000"/><color rgb="FF00FF00"/></colorScale></cfRule>
        <cfRule type="dataBar"><dataBar><color rgb="FF3B82F6"/></dataBar></cfRule>
      </conditionalFormatting>
      <drawing r:id="rd"/></worksheet>`,
    });
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load({ bytes: xlsx, fileName: "cf.xlsx", mimeType: XLSX_MIME }, {});
    expect(info.warnings?.some((w) => w.includes("chart"))).toBe(true);
    const { canvas, calls } = makeFakeCanvas();
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(calls.some((c) => c.fn === "fillRect" && c.fillStyle === "#ff0000")).toBe(true);
    expect(calls.some((c) => c.fn === "fillRect" && c.fillStyle === "#00ff00")).toBe(true);
    expect(calls.some((c) => c.fn === "fillRect" && c.fillStyle === "#3b82f6")).toBe(true);
    expect(calls.some((c) => c.fn === "fillText" && c.args[0] === "QSales")).toBe(true);
    expect(
      calls.some((c) => c.fn === "fillText" && String(c.args[0]).includes("Chart unavailable")),
    ).toBe(true);
  });

  it("#566: wide <col min='1' max='210' width='8'/> matches split ranges and keeps HB3 searchable", async () => {
    const build = (colsXml: string) =>
      makeXlsx({
        "xl/workbook.xml": `<workbook><sheets><sheet name="Wide" sheetId="1" r:id="r1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
        "xl/worksheets/sheet1.xml": `<worksheet><cols>${colsXml}</cols><sheetData><row r="3"><c r="HB3"><v>98765</v></c></row></sheetData></worksheet>`,
      });
    const single = build('<col min="1" max="210" width="8"/>');
    const split = build(
      '<col min="1" max="65" width="8"/><col min="66" max="130" width="8"/><col min="131" max="195" width="8"/><col min="196" max="210" width="8"/>',
    );
    const a1 = new XlsxDocumentAdapter();
    const a2 = new XlsxDocumentAdapter();
    const i1 = await a1.load({ bytes: single, fileName: "w1.xlsx", mimeType: XLSX_MIME }, {});
    const i2 = await a2.load({ bytes: split, fileName: "w2.xlsx", mimeType: XLSX_MIME }, {});
    expect(i1.pages[0]?.width).toBe(i2.pages[0]?.width);
    expect((await a1.search("98765")).matches).toHaveLength(1);
    expect((await a2.search("98765")).matches).toHaveLength(1);
  });

  it("#567: single-quoted XML attributes in sheet1.xml match double-quoted shared string resolution", async () => {
    const build = (sheetXml: string) =>
      makeXlsx({
        "xl/workbook.xml": `<workbook><sheets><sheet name="Quotes" sheetId="1" r:id="r1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
        "xl/sharedStrings.xml": `<sst><si><t>매출 요약표</t></si><si><t>항목</t></si></sst>`,
        "xl/worksheets/sheet1.xml": sheetXml,
      });
    const dbl = build(
      `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row></sheetData></worksheet>`,
    );
    const sgl = build(
      `<worksheet><sheetData><row r='1'><c r='A1' t='s'><v>0</v></c><c r='B1' t='s'><v>1</v></c></row></sheetData></worksheet>`,
    );
    const a1 = new XlsxDocumentAdapter();
    const a2 = new XlsxDocumentAdapter();
    await a1.load({ bytes: dbl, fileName: "d.xlsx", mimeType: XLSX_MIME }, {});
    await a2.load({ bytes: sgl, fileName: "s.xlsx", mimeType: XLSX_MIME }, {});
    expect((await a2.getPageText(0)).fullText).toBe((await a1.getPageText(0)).fullText);
    expect((await a2.getPageText(0)).fullText).toContain("매출 요약표");
  });

  it("#568: narrow merged cell A1:B1 right edge aligns exactly with C1 without overlapping", async () => {
    const build = (w: number) =>
      makeXlsx({
        "xl/workbook.xml": `<workbook><sheets><sheet name="Merge" sheetId="1" r:id="r1"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
        "xl/worksheets/sheet1.xml": `<worksheet><cols><col min="1" max="3" width="${w}"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Merged</t></is></c><c r="C1"><v>123</v></c></row></sheetData><mergeCells><mergeCell ref="A1:B1"/></mergeCells></worksheet>`,
      });
    const adapter = new XlsxDocumentAdapter();
    await adapter.load({ bytes: build(6), fileName: "m6.xlsx", mimeType: XLSX_MIME }, {});
    const { canvas, calls } = makeFakeCanvas();
    await adapter.renderPage(0, canvas, { scale: 1 });
    const strokes = calls.filter((c) => c.fn === "strokeRect");
    const mergedStroke = strokes.find((s) => s.args[0] === 42 && s.args[1] === 60);
    const c1Stroke = strokes.find((s) => s.args[0] === 138 && s.args[1] === 60);
    expect(mergedStroke?.args[2]).toBe(96);
    expect((mergedStroke?.args[0] as number) + (mergedStroke?.args[2] as number)).toBe(
      c1Stroke?.args[0],
    );
  });

  it("#571: renders explicit opaque black solid fill (#000000) while ignoring patternType='none'", async () => {
    const xlsx = makeXlsx({
      "xl/workbook.xml": `<workbook><sheets><sheet name="Blk" sheetId="1" r:id="r1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/styles.xml": `<styleSheet>
        <fonts count="1"><font><sz val="12"/></font></fonts>
        <fills count="3">
          <fill><patternFill patternType="none"><fgColor rgb="FF000000"/></patternFill></fill>
          <fill><patternFill patternType="solid"><fgColor rgb="FF000000"/></patternFill></fill>
          <fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/></patternFill></fill>
        </fills>
        <cellXfs count="3">
          <xf fontId="0" fillId="0"/>
          <xf fontId="0" fillId="1"/>
          <xf fontId="0" fillId="2"/>
        </cellXfs>
      </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>1</v></c><c r="B1" s="2"><v>2</v></c><c r="C1" s="0"><v>3</v></c></row></sheetData></worksheet>`,
    });
    const adapter = new XlsxDocumentAdapter();
    await adapter.load({ bytes: xlsx, fileName: "blk.xlsx", mimeType: XLSX_MIME }, {});
    const { canvas, calls } = makeFakeCanvas();
    await adapter.renderPage(0, canvas, { scale: 1 });
    expect(calls.some((c) => c.fn === "fillRect" && c.fillStyle === "#000000")).toBe(true);
    expect(calls.some((c) => c.fn === "fillRect" && c.fillStyle === "#dbeafe")).toBe(true);
  });

  it("#580: renders font color/size/auto-contrast, overflows left-aligned text across empty cells, and strips rPh", async () => {
    const xlsx = makeXlsx({
      "xl/workbook.xml": `<workbook><sheets><sheet name="Hdr" sheetId="1" r:id="r1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/sharedStrings.xml": `<sst><si><t>漢字</t><rPh sb="0" eb="2"><t>かんじ</t></rPh></si></sst>`,
      "xl/styles.xml": `<styleSheet>
        <fonts count="2">
          <font><sz val="12"/></font>
          <font><b/><sz val="20"/><color rgb="FFFFFFFF"/></font>
        </fonts>
        <fills count="2">
          <fill><patternFill patternType="none"/></fill>
          <fill><patternFill patternType="solid"><fgColor rgb="FF1F2937"/></patternFill></fill>
        </fills>
        <cellXfs count="3">
          <xf fontId="0" fillId="0"/>
          <xf fontId="1" fillId="1"/>
          <xf fontId="0" fillId="1"/>
        </cellXfs>
      </styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
        <row r="1"><c r="A1" s="1" t="inlineStr"><is><t>Very Long Dark Header Title</t></is></c></row>
        <row r="2"><c r="A2" s="2" t="inlineStr"><is><t>AutoContrast</t></is></c><c r="B2" t="s"><v>0</v></c></row>
      </sheetData></worksheet>`,
    });
    const adapter = new XlsxDocumentAdapter();
    await adapter.load({ bytes: xlsx, fileName: "hdr.xlsx", mimeType: XLSX_MIME }, {});
    const full = (await adapter.getPageText(0)).fullText;
    expect(full).toContain("漢字");
    expect(full).not.toContain("かんじ");
    const { canvas, calls } = makeFakeCanvas();
    await adapter.renderPage(0, canvas, { scale: 1 });
    const titleCall = calls.find(
      (c) => c.fn === "fillText" && c.args[0] === "Very Long Dark Header Title",
    );
    expect(titleCall?.fillStyle).toBe("#ffffff");
    expect(titleCall?.font).toContain("700 20px");
    const autoCall = calls.find((c) => c.fn === "fillText" && c.args[0] === "AutoContrast");
    expect(autoCall?.fillStyle).toBe("#ffffff");
  });

  it("#597: budgets 200k cell limit per sheet so sheet 2 'Total' still shows 777 and emits warnings", async () => {
    // 2001 rows x 101 cols = 202,101 cells in sheet 1, plus 1 cell (777) in sheet 2
    const rows: string[] = [];
    for (let r = 1; r <= 2001; r++) {
      let cells = "";
      for (let c = 1; c <= 101; c++) cells += `<c><v>1</v></c>`;
      rows.push(`<row r="${r}">${cells}</row>`);
    }
    const xlsx = makeXlsx({
      "xl/workbook.xml": `<workbook><sheets><sheet name="Big" sheetId="1" r:id="r1"/><sheet name="Total" sheetId="2" r:id="r2"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`,
      "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>777</v></c></row></sheetData></worksheet>`,
    });
    const wb = await parseXlsxArchive(xlsx, "big.xlsx");
    expect(wb.sheets[0]?.truncatedCells).toBe(true);
    expect(wb.warnings?.some((w) => w.includes("Big") && w.includes("omitted"))).toBe(true);
    expect(wb.sheets[1]?.cells.get("0:0")?.value).toBe("777");
  });
});
