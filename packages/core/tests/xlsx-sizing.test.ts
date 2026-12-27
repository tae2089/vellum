import { afterEach, describe, expect, it } from "vitest";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import {
  DEFAULT_OOXML_WASM_THRESHOLD_BYTES,
  type OoxmlWasmExports,
  setOfficeWasmModule,
} from "../src/worker/office-wasm-bridge.js";
import { buildXlsx } from "./helpers/xlsx-package.js";

function openBook(inner: string) {
  const bytes = buildXlsx({ sheetXml: `<worksheet>${inner}</worksheet>` });
  return parseXlsxArchive(bytes, "sizing.xlsx");
}

async function openSheet(inner: string): Promise<XlsxSheet> {
  const sheet = (await openBook(inner)).sheets[0];
  if (!sheet) throw new Error("missing sheet");
  return sheet;
}

const ONE_ROW = `<sheetData><row r="1">${["A", "B", "C", "D"]
  .map((c) => `<c r="${c}1"><v>1</v></c>`)
  .join("")}</row></sheetData>`;

describe("XLSX column widths", () => {
  it("#2552: baseColWidth sizes columns when the sheet has no defaultColWidth", async () => {
    const width = async (attrs: string) =>
      computeXlsxGridLayout(await openSheet(`<sheetFormatPr ${attrs}/>${ONE_ROW}`)).colWidths[0];
    const twenty = await width(`baseColWidth="20" defaultRowHeight="15"`);
    // 20 characters plus the padding every column carries.
    expect(twenty).toBeGreaterThanOrEqual(150);
    expect(twenty).toBeLessThan(165);
    expect(await width(`baseColWidth="20" defaultColWidth="30"`)).toBe(225);
  });

  it("#2676: a column of width 0 is hidden and a thin column stays thin", async () => {
    const { sheets, hiddenSummary } =
      await openBook(`<cols><col min="2" max="2" width="0" customWidth="1"/>
      <col min="3" max="3"/><col min="4" max="4" width="0.5" customWidth="1"/></cols>${ONE_ROW}`);
    const { colWidths } = computeXlsxGridLayout(sheets[0] as XlsxSheet);
    expect(colWidths[1]).toBe(0);
    expect(colWidths[2]).toBe(colWidths[0]);
    expect(colWidths[3]).toBe(4);
    expect(hiddenSummary.hiddenColCount).toBe(1);
  });

  it("#2682: a wide column keeps the width the file gives it", async () => {
    const sheet = await openSheet(
      `<cols><col min="1" max="1" width="90" customWidth="1"/></cols>${ONE_ROW}`,
    );
    expect(computeXlsxGridLayout(sheet).colWidths[0]).toBe(675);
    const byDefault = await openSheet(`<sheetFormatPr defaultColWidth="60"/>${ONE_ROW}`);
    expect(computeXlsxGridLayout(byDefault).colWidths[0]).toBe(450);
  });

  it("#2682: widths past Excel's 255 characters are bounded", async () => {
    const sheet = await openSheet(`<cols><col min="1" max="1" width="99999"/></cols>${ONE_ROW}`);
    expect(computeXlsxGridLayout(sheet).colWidths[0]).toBe(1913);
  });

  it("#2682: wide columns shrink rather than push later columns off the canvas limit", async () => {
    const sheet = await openSheet(`<cols><col min="1" max="30" width="200"/></cols>
      <sheetData><row r="1"><c r="A1"><v>1</v></c><c r="AD1"><v>1</v></c></row></sheetData>`);
    const layout = computeXlsxGridLayout(sheet);
    expect(layout.colWidths).toHaveLength(30);
    expect(layout.truncatedCols).toBe(false);
    expect(layout.width).toBeLessThanOrEqual(16384);
  });
});

const row = (r: number, attrs = "", value = `<v>${r}</v>`) =>
  `<row r="${r}" ${attrs}><c r="A${r}">${value}</c></row>`;

describe("XLSX row heights", () => {
  it("#2676: a row of height 0 is hidden and a thin row stays thin", async () => {
    const { sheets, hiddenSummary } = await openBook(
      `<sheetData>${row(1)}${row(2, `ht="0" customHeight="1"`)}${row(3)}${row(4, `ht="3" customHeight="1"`)}${row(5, `hidden="1"`)}${row(6)}</sheetData>`,
    );
    const { rowHeights } = computeXlsxGridLayout(sheets[0] as XlsxSheet);
    expect(rowHeights[1]).toBe(0);
    expect(rowHeights[3]).toBe(4);
    expect(rowHeights[4]).toBe(0);
    expect(rowHeights[5]).toBe(rowHeights[0]);
    expect(hiddenSummary.hiddenRowCount).toBe(2);
    expect(sheets[0]?.cells.has("1:0")).toBe(false);
  });

  it("#2677: zeroHeight hides every row the file does not list", async () => {
    const { sheets, hiddenSummary } = await openBook(
      `<sheetFormatPr defaultRowHeight="15" zeroHeight="1"/><sheetData>${row(1)}${row(2, `hidden="0"`)}${row(3)}${row(9)}</sheetData>`,
    );
    const { rowHeights } = computeXlsxGridLayout(sheets[0] as XlsxSheet);
    expect(rowHeights.map((h) => h > 0)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(hiddenSummary.hiddenRowCount).toBe(5);
  });
});

describe("XLSX sheets that reach far down", () => {
  async function load(inner: string) {
    const adapter = new XlsxDocumentAdapter();
    const bytes = buildXlsx({ sheetXml: `<worksheet>${inner}</worksheet>` });
    const info = await adapter.load(
      { kind: "bytes", bytes, fileName: "far.xlsx", mimeType: "" },
      {},
    );
    return { adapter, info };
  }

  it("#2701: a formatted empty row at the bottom adds no pages", async () => {
    const { adapter, info } = await load(
      `<sheetData>${row(1)}<row r="1048576" ht="20" customHeight="1"/></sheetData>`,
    );
    expect(info.pageCount).toBe(1);
    adapter.dispose();
  });

  it("#2701: a value in the last row opens and stays findable", async () => {
    const { adapter, info } = await load(
      `<sheetData>${row(1)}${row(1048576, "", "<v>424242</v>")}</sheetData>`,
    );
    expect(info.pageCount).toBe(2);
    const hits = await adapter.search("424242");
    expect(hits.matches.map((h) => h.pageIndex)).toEqual([1]);
    adapter.dispose();
  });

  it("#2701: empty rows next to the data are still shown", async () => {
    const sheet = await openSheet(
      `<sheetData>${row(1)}<row r="5" ht="40" customHeight="1"/></sheetData>`,
    );
    expect(sheet.rows).toBe(5);
  });

  it("#2701: sheets with too many filled pages are still refused", async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => row(i * 400 + 1)).join("");
    await expect(load(`<sheetData>${rows}</sheetData>`)).rejects.toMatchObject({
      details: { limit: 2000 },
    });
  });
});

describe("XLSX row sizes when WASM reads the cells", () => {
  afterEach(() => setOfficeWasmModule(null));

  it("#2676, #2677: height 0, thin and unlisted rows match the other parser", async () => {
    const cell = (r: number) => ({ row: r - 1, col: 0, ref: `A${r}`, value: "x", rawType: "s" });
    const parsed = JSON.stringify({
      cells: [cell(1), cell(2), cell(3), cell(6)],
      merges: [],
      omittedCellCount: 0,
      truncatedCells: false,
      rowHeights: [[2, 16]],
    });
    let calls = 0;
    const heap = new Uint8Array(1 << 20);
    setOfficeWasmModule({
      // biome-ignore lint/style/useNamingConvention: Emscripten export
      HEAPU8: heap,
      _malloc: () => 8,
      _free: () => {},
      // biome-ignore lint/style/useNamingConvention: Emscripten export
      _vellum_rs_free_string: () => {},
      stringToUTF8: () => {},
      // biome-ignore lint/style/useNamingConvention: Emscripten export
      UTF8ToString: () => parsed,
      // biome-ignore lint/style/useNamingConvention: Emscripten export
      _vellum_rs_parse_xlsx_sheet_xml: () => {
        calls += 1;
        return 1;
      },
    } as unknown as OoxmlWasmExports);
    const { sheets, hiddenSummary } = await openBook(
      `<sheetFormatPr zeroHeight="1"/>${" ".repeat(DEFAULT_OOXML_WASM_THRESHOLD_BYTES)}<sheetData>${row(1)}${row(2, `ht="0"`)}${row(3, `ht="3"`)}${row(6)}</sheetData>`,
    );
    expect(calls).toBe(1);
    const { rowHeights } = computeXlsxGridLayout(sheets[0] as XlsxSheet);
    expect(rowHeights.slice(1, 5)).toEqual([0, 4, 0, 0]);
    expect(hiddenSummary.hiddenRowCount).toBe(3);
    expect(sheets[0]?.cells.has("1:0")).toBe(false);
  });
});
