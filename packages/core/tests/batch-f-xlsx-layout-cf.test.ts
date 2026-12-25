import { describe, expect, it, vi } from "vitest";
import { parseConditionalFormatting } from "../src/adapters/office-charts-omml.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { drawXlsxGridCells, wrapXlsxCellLines } from "../src/adapters/xlsx/xlsx-cell-draw.js";
import { buildConditionalFillMap } from "../src/adapters/xlsx/xlsx-cf-eval.js";
import { collectCfWarnings } from "../src/adapters/xlsx/xlsx-cols.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxCell, XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";

function storeZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const entries = Object.entries(files).map(([name, data]) => ({
    name: enc.encode(name),
    data: typeof data === "string" ? enc.encode(data) : data,
  }));
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const lh = new Uint8Array(30 + e.name.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, e.name.length, true);
    lh.set(e.name, 30);
    locals.push(lh, e.data);

    const ch = new Uint8Array(46 + e.name.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, e.name.length, true);
    cv.setUint32(42, offset, true);
    ch.set(e.name, 46);
    centrals.push(ch);
    offset += lh.length + e.data.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + eocd.length);
  let pos = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function makeCell(row: number, col: number, value: string, extra?: Partial<XlsxCell>): XlsxCell {
  const num = Number(value);
  const isNum = value !== "" && Number.isFinite(num);
  return {
    row,
    col,
    ref: `${String.fromCharCode(65 + col)}${row + 1}`,
    value,
    rawType: isNum ? "n" : "inlineStr",
    ...(isNum ? { rawNumericValue: num } : {}),
    ...extra,
  };
}

function makeMatrixSheet(): XlsxSheet {
  return {
    name: "Sheet1",
    rows: 2,
    cols: 2,
    cells: new Map([
      ["0:0", makeCell(0, 0, "95")],
      ["0:1", makeCell(0, 1, "5")],
      ["1:0", makeCell(1, 0, "5")],
      ["1:1", makeCell(1, 1, "95")],
    ]),
    merges: [],
    colWidths: new Map(),
    dxfs: [{ fill: "#ff0000" }, { fill: "#00ff00" }],
  };
}

describe("Batch F — XLSX images, conditional formatting, CJK wrap & layout (#709, #711–#714, #724, #725)", () => {
  it("#709: parses unprefixed openpyxl oneCellAnchor images, expands sheet bounds, and warns on missing media", async () => {
    const png1x1 = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0,
      0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 12, 73, 68, 65, 84, 8, 0xd7, 99, 0xf8,
      0xcf, 0xc0, 0, 0, 3, 1, 1, 0, 0x18, 0xdd, 0x8d, 0xb0, 0, 0, 0, 0, 73, 69, 78, 68, 0xae, 0x42,
      0x60, 0x82,
    ]);
    const zipBytes = storeZip({
      "xl/workbook.xml":
        '<workbook><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      "xl/worksheets/sheet1.xml":
        '<worksheet><sheetData><row r="1"><c r="E1" t="inlineStr"><is><t>end</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>',
      "xl/worksheets/_rels/sheet1.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="../drawings/drawing1.xml"/></Relationships>',
      "xl/drawings/drawing1.xml": `<wsDr xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">
        <oneCellAnchor><from><col>5</col><row>1</row></from><ext cx="1905000" cy="952500"/>
          <pic><blipFill><blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/></blipFill></pic>
        </oneCellAnchor>
        <oneCellAnchor><from><col>5</col><row>3</row></from><ext cx="952500" cy="952500"/>
          <pic><blipFill><blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId2"/></blipFill></pic>
        </oneCellAnchor></wsDr>`,
      "xl/drawings/_rels/drawing1.xml.rels":
        '<Relationships><Relationship Id="rId1" Target="../media/image1.png"/><Relationship Id="rId2" Target="../media/missing.png"/></Relationships>',
      "xl/media/image1.png": png1x1,
    });
    const wb = await parseXlsxArchive(zipBytes, "openpyxl-img.xlsx");
    const sheet = wb.sheets[0];
    expect(sheet?.images).toHaveLength(1);
    expect(sheet?.images?.[0]).toMatchObject({
      fromCol: 5,
      fromRow: 1,
      mediaPath: "xl/media/image1.png",
      widthPx: 200,
      heightPx: 100,
    });
    // Data only reached column E (index 4), image at F2 (index 5) width 200px expands cols >= 7.
    expect(sheet?.cols ?? 0).toBeGreaterThanOrEqual(7);
    expect(wb.warnings?.some((w) => w.includes("missing.png"))).toBe(true);
  });

  it("#711: evaluates relative/absolute CF expression references without self-cell fallback", () => {
    const absColSheet = makeMatrixSheet();
    absColSheet.conditionalRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="B1:B2"><cfRule type="expression" dxfId="0" priority="1"><formula>$A1&gt;90</formula></cfRule></conditionalFormatting>',
    );
    const absColMap = buildConditionalFillMap(absColSheet);
    expect(absColMap.get("0:1")?.bgColor).toBe("#ff0000");
    expect(absColMap.get("1:1")?.bgColor).toBeUndefined();

    const relSheet = makeMatrixSheet();
    relSheet.conditionalRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="B1:B2"><cfRule type="expression" dxfId="0" priority="1"><formula>B1&gt;90</formula></cfRule></conditionalFormatting>',
    );
    const relMap = buildConditionalFillMap(relSheet);
    expect(relMap.get("0:1")?.bgColor).toBeUndefined();
    expect(relMap.get("1:1")?.bgColor).toBe("#ff0000");

    const absBothSheet = makeMatrixSheet();
    absBothSheet.conditionalRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="B1:B2"><cfRule type="expression" dxfId="0" priority="1"><formula>$A$1&gt;90</formula></cfRule></conditionalFormatting>',
    );
    const absBothMap = buildConditionalFillMap(absBothSheet);
    expect(absBothMap.get("0:1")?.bgColor).toBe("#ff0000");
    expect(absBothMap.get("1:1")?.bgColor).toBe("#ff0000");

    const badRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="A1"><cfRule type="expression" dxfId="0"><formula>SUM(A1:A2)&gt;50</formula></cfRule></conditionalFormatting>',
    );
    expect(collectCfWarnings("Sheet1", badRules)).toHaveLength(1);
    const badSheet = makeMatrixSheet();
    badSheet.conditionalRules = badRules;
    expect(buildConditionalFillMap(badSheet).size).toBe(0);
  });

  it("#712 & #713: honors priority/stopIfTrue regardless of XML order and evaluates sparse sqref > 10,000", () => {
    const orderA = makeMatrixSheet();
    orderA.conditionalRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="A1:B2">' +
        '<cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1" stopIfTrue="1"><formula>90</formula></cfRule>' +
        '<cfRule type="cellIs" operator="greaterThan" dxfId="1" priority="2" stopIfTrue="1"><formula>90</formula></cfRule>' +
        "</conditionalFormatting>",
    );
    const orderB = makeMatrixSheet();
    orderB.conditionalRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="A1:B2">' +
        '<cfRule type="cellIs" operator="greaterThan" dxfId="1" priority="2" stopIfTrue="1"><formula>90</formula></cfRule>' +
        '<cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1" stopIfTrue="1"><formula>90</formula></cfRule>' +
        "</conditionalFormatting>",
    );
    expect(buildConditionalFillMap(orderA).get("0:0")?.bgColor).toBe("#ff0000");
    expect(buildConditionalFillMap(orderB).get("0:0")?.bgColor).toBe("#ff0000");
    expect(buildConditionalFillMap(orderB).get("1:1")?.bgColor).toBe("#ff0000");

    // #713: 10,001-cell range must still highlight populated A1=95.
    const sparseSheet = makeMatrixSheet();
    sparseSheet.conditionalRules = parseConditionalFormatting(
      '<conditionalFormatting sqref="A1:A10001"><cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1"><formula>90</formula></cfRule></conditionalFormatting>',
    );
    expect(buildConditionalFillMap(sparseSheet).get("0:0")?.bgColor).toBe("#ff0000");
  });

  it("#725: overrides base cell fill/color with CF and supports string equal/notEqual", () => {
    const sheet: XlsxSheet = {
      name: "S",
      rows: 1,
      cols: 2,
      cells: new Map([
        ["0:0", makeCell(0, 0, "95", { fill: "#ffffff", color: "#000000" })],
        ["0:1", makeCell(0, 1, "완료")],
      ]),
      merges: [],
      colWidths: new Map(),
      dxfs: [{ fill: "#ff0000", color: "#ffffff" }, { fill: "#dcfce7" }],
      conditionalRules: parseConditionalFormatting(
        '<conditionalFormatting sqref="A1"><cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1"><formula>90</formula></cfRule></conditionalFormatting>' +
          '<conditionalFormatting sqref="B1"><cfRule type="cellIs" operator="equal" dxfId="1" priority="1"><formula>"완료"</formula></cfRule></conditionalFormatting>',
      ),
    };
    const cfMap = buildConditionalFillMap(sheet);
    expect(cfMap.get("0:1")?.bgColor).toBe("#dcfce7");

    const fills: string[] = [];
    const ctx = {
      textBaseline: "",
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
      font: "",
      textAlign: "",
      fillRect: () => fills.push(String(ctx.fillStyle)),
      strokeRect: vi.fn(),
      fillText: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    drawXlsxGridCells(
      ctx,
      sheet,
      {
        rowStart: 0,
        colWidths: [104, 104],
        rowYs: [60],
        mergeByOrigin: new Map(),
        hiddenCells: new Set(),
      },
      "sans-serif",
      cfMap,
      (_r, c) => ({ x: 42 + c * 104, y: 60, w: 104, h: 26 }),
      104,
      () => 104,
    );
    expect(fills).toContain("#ff0000");
    expect(fills).not.toContain("#ffffff");
  });

  it("#724: wraps unspaced and spaced Korean text within 104px cell width and grows row height", () => {
    const unspaced = "가나다라마바사아자차카타파하가나다라";
    const lines = wrapXlsxCellLines(unspaced, 104, 12, true);
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const spacedLines = wrapXlsxCellLines("고객지원센터 담당자 앞", 104, 12, true);
    expect(spacedLines.length).toBeGreaterThanOrEqual(2);

    const sheet: XlsxSheet = {
      name: "Wrap",
      rows: 1,
      cols: 2,
      cells: new Map([
        ["0:0", makeCell(0, 0, unspaced, { wrapText: true })],
        ["0:1", makeCell(0, 1, "right")],
      ]),
      merges: [],
      colWidths: new Map([[0, 104]]),
    };
    const layout = computeXlsxGridLayout(sheet);
    expect(layout.rowHeights[0] ?? 0).toBeGreaterThan(26);
  });

  it("#714: load() page height matches renderPage() CSS canvas height for default, custom ht=60, and hidden rows", async () => {
    const buildRows = (mode: "default" | "tall" | "hidden") => {
      const out: string[] = [];
      for (let r = 1; r <= 40; r++) {
        const attr =
          mode === "tall" && r <= 39
            ? ' ht="60" customHeight="1"'
            : mode === "hidden" && r <= 39
              ? ' hidden="1"'
              : "";
        out.push(`<row r="${r}"${attr}><c r="A${r}"><v>${r}</v></c></row>`);
      }
      return out.join("");
    };
    for (const mode of ["default", "tall", "hidden"] as const) {
      const bytes = storeZip({
        "xl/workbook.xml":
          '<workbook><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels":
          '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${buildRows(mode)}</sheetData></worksheet>`,
      });
      const adapter = new XlsxDocumentAdapter();
      const info = await adapter.load(
        {
          bytes,
          fileName: `${mode}.xlsx`,
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
        { assetsPath: "/" },
      );
      const canvas = {
        style: { width: "", height: "" },
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          fillText: vi.fn(),
          translate: vi.fn(),
          rotate: vi.fn(),
          scale: vi.fn(),
          beginPath: vi.fn(),
          rect: vi.fn(),
          clip: vi.fn(),
        }),
      } as unknown as HTMLCanvasElement;
      await adapter.renderPage(0, canvas, { scale: 1, devicePixelRatio: 1 });
      const renderedCssH = Number.parseInt(canvas.style.height, 10);
      expect(info.pages[0]?.height).toBe(renderedCssH);
      adapter.dispose();
    }
  });
});
