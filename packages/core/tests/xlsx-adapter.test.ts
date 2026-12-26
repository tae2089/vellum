import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildXlsxPageSpans,
  computeXlsxGridLayout,
  MAX_XLSX_CANVAS_DIM,
} from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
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
  it("keeps sparse cell coordinates separate from searchable text and offsets (#1718)", async () => {
    const xlsx = buildStoredZip([
      {
        name: "xl/workbook.xml",
        content: '<workbook><sheets><sheet name="목록" r:id="r1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>품목</t></is></c>
            <c r="C1" t="inlineStr"><is><t>가격</t></is></c>
          </row>
          <row r="3"><c r="D3"><v>1200</v></c></row>
        </sheetData></worksheet>`,
      },
    ]);
    const engine = new VellumEngine();
    await engine.load(new File([xlsx], "sparse.xlsx"));
    const { spans, fullText } = await engine.getPageText(0);
    expect(fullText).toBe("목록 품목 가격 1200");
    expect(spans).toMatchObject([
      { text: "품목", cell: { row: 0, column: 0 }, charStart: 3, charEnd: 5 },
      { text: "가격", cell: { row: 0, column: 2 }, charStart: 6, charEnd: 8 },
      { text: "1200", cell: { row: 2, column: 3 }, charStart: 9, charEnd: 13 },
    ]);
    const { matches } = await engine.search("품목 가격");
    expect(matches).toEqual([{ pageIndex: 0, rects: [spans[0].rect, spans[1].rect] }]);
    engine.dispose();
  });

  it("does not assign worksheet cells to chart, shape or control labels (#1718)", () => {
    const anchor = { fromRow: 0, fromCol: 0, toRow: 1, toCol: 1 };
    const sheet: XlsxSheet = {
      name: "Sheet",
      rows: 2,
      cols: 2,
      cells: new Map(),
      merges: [],
      colWidths: new Map(),
      charts: [{ ...anchor, chart: null, fallbackLabel: "Chart" }],
      shapes: [{ ...anchor, text: "Shape" }],
      controls: [{ ...anchor, kind: "checkbox", checked: true, label: "Control" }],
    };
    const { spans, fullText } = buildXlsxPageSpans(sheet, computeXlsxGridLayout(sheet));
    expect(fullText).toBe("Sheet Chart Shape Control");
    expect(spans.map(({ text }) => text)).toEqual(["Chart", "Shape", "Control"]);
    for (const span of spans) {
      expect(span).not.toHaveProperty("cell");
      expect(fullText.slice(span.charStart, span.charEnd)).toBe(span.text);
    }
  });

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

  it("supports Korean wholeWord search and separates multiple matches on the same sheet (#183, #184)", async () => {
    const fixtureBytes = readFileSync(
      resolve(import.meta.dirname, "../../../tests/fixtures/korean-sample.xlsx"),
    );
    const engine = new VellumEngine();
    await engine.load(
      new File([fixtureBytes], "korean-sample.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );

    const wholeHit = await engine.search("매출", { wholeWord: true });
    expect(wholeHit.matches.length).toBeGreaterThanOrEqual(1);

    const sumHits = await engine.search("합계");
    const sheet0Hits = sumHits.matches.filter((m) => m.pageIndex === 0);
    expect(sheet0Hits.length).toBeGreaterThanOrEqual(2);
    engine.dispose();

    // Intra-span multiple matches
    const xlsx = buildStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="S1" r:id="r1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>합계와 합계</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    const engine2 = new VellumEngine();
    await engine2.load(
      new File([xlsx], "intra.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    const intraHits = await engine2.search("합계");
    expect(intraHits.matches).toHaveLength(2);
    expect(intraHits.matches[0]?.rects[0]?.left).not.toBe(intraHits.matches[1]?.rects[0]?.left);
    engine2.dispose();
  });

  it("paginates 3000+ row sheets and caps extreme A1:XFD1 merges within canvas limits (#213)", async () => {
    const rowsXml = Array.from(
      { length: 3000 },
      (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c></row>`,
    ).join("");
    const bigXlsx = buildStoredZip([
      {
        name: "xl/workbook.xml",
        content: `<workbook><sheets><sheet name="Big" r:id="r1"/><sheet name="Wide" r:id="r2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData>${rowsXml}</sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>전체 병합</t></is></c></row></sheetData><mergeCells><mergeCell ref="A1:XFD1"/></mergeCells></worksheet>`,
      },
    ]);

    const engine = new VellumEngine();
    const info = await engine.load(
      new File([bigXlsx], "big.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    expect(info.pageCount).toBe(9); // 8 pages for 3000 rows + 1 page for Wide sheet
    expect((await engine.getPageText(1)).spans[0]?.cell).toEqual({
      sheetIndex: 0,
      row: 400,
      column: 0,
    });
    expect((await engine.getPageText(8)).spans[0]?.cell).toEqual({
      sheetIndex: 1,
      row: 0,
      column: 0,
    });
    for (const p of info.pages) {
      expect(p.width).toBeLessThanOrEqual(MAX_XLSX_CANVAS_DIM);
      expect(p.height).toBeLessThanOrEqual(MAX_XLSX_CANVAS_DIM);
    }

    const drawnTexts: string[] = [];
    const mockCtx = {
      save() {},
      restore() {},
      fillRect() {},
      strokeRect() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      rect() {},
      clip() {},
      fillText(text: string) {
        drawnTexts.push(text);
      },
    };
    const mockCanvas = {
      width: 0,
      height: 0,
      style: { width: "", height: "" },
      getContext: () => mockCtx,
    } as unknown as HTMLCanvasElement;

    await engine.renderPage(8, mockCanvas, { scale: 1, devicePixelRatio: 1 });
    expect(mockCanvas.width).toBeLessThanOrEqual(MAX_XLSX_CANVAS_DIM);
    expect(drawnTexts).toContain("전체 병합");
    expect(drawnTexts.some((t) => t.includes("캔버스 한도"))).toBe(true);
    engine.dispose();
  });
});
