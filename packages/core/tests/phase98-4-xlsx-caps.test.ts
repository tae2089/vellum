import { describe, expect, it } from "vitest";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import {
  countUniqueHiddenCols,
  mergeColHiddenRanges,
  resolveXlsxCellText,
  XLSX_MAX_TOTAL_CELL_CHARS,
  XLSX_MAX_TOTAL_PAGES,
} from "../src/adapters/xlsx/xlsx-caps.js";
import { isColHidden, parseColMeta, resolveXlsxColWidth } from "../src/adapters/xlsx/xlsx-cols.js";
import {
  computeXlsxColumnLayout,
  normalizeColWidthRangesForSweep,
} from "../src/adapters/xlsx/xlsx-layout.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { buildXlsxPageSpans, computeXlsxGridLayout } from "../src/adapters/xlsx/xlsx-renderer.js";
import type { XlsxSheet } from "../src/adapters/xlsx/xlsx-types.js";
import { VellumError } from "../src/errors.js";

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

function makeWorkbookZip(
  sheets: Array<{ name: string; xml: string }>,
  sharedStringsXml?: string,
  stylesXml?: string,
): Uint8Array {
  const sheetTags = sheets
    .map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  const relTags = sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/>`,
    )
    .join("");
  const files = [
    { name: "xl/workbook.xml", content: `<workbook><sheets>${sheetTags}</sheets></workbook>` },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<Relationships>${relTags}</Relationships>`,
    },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content: s.xml })),
  ];
  if (sharedStringsXml !== undefined) {
    files.push({ name: "xl/sharedStrings.xml", content: sharedStringsXml });
  }
  if (stylesXml !== undefined) {
    files.push({ name: "xl/styles.xml", content: stylesXml });
  }
  return buildStoredZip(files);
}

function makeRepeatedSharedRefSheet(
  cellCount: number,
  ssIndex = 0,
  colPrefix = "",
  extraAttrs = "",
): string {
  const rows: string[] = [];
  for (let r = 0; r < cellCount; r++) {
    rows.push(`<row r="${r + 1}"><c r="A${r + 1}" t="s"${extraAttrs}><v>${ssIndex}</v></c></row>`);
  }
  return `<worksheet>${colPrefix}<sheetData>${rows.join("")}</sheetData></worksheet>`;
}

describe("Phase 98-4: XLSX shared strings total char cap (#1281)", () => {
  it("shares and interns repeated shared string references across cells and duplicate <si> entries", async () => {
    const payload = "공유문자열_반복테스트_";
    const stylesXml = `<styleSheet>
      <numFmts><numFmt numFmtId="164" formatCode="&quot;항목: &quot;@"/></numFmts>
      <fonts><font/></fonts><fills><fill/></fills>
      <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>
    </styleSheet>`;
    const zip = makeWorkbookZip(
      [
        {
          name: "Shared",
          xml: `<worksheet><sheetData>
            <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
            <row r="2"><c r="A2" t="s" s="1"><v>0</v></c><c r="B2" t="s" s="1"><v>0</v></c></row>
          </sheetData></worksheet>`,
        },
      ],
      `<sst><si><t>${payload}</t></si><si><t>${payload}</t></si></sst>`,
      stylesXml,
    );

    const wb = await parseXlsxArchive(zip, "shared.xlsx");
    expect(wb.sharedStrings).toHaveLength(2);
    expect(Object.is(wb.sharedStrings?.[0], wb.sharedStrings?.[1])).toBe(true);

    const s1 = wb.sheets[0];
    const a1 = s1?.cells.get("0:0");
    const b1 = s1?.cells.get("0:1");
    expect(a1?.sharedStringIndex).toBe(0);
    expect(b1?.sharedStringIndex).toBe(1);
    expect(a1?.value).toBe(payload);
    expect(Object.is(a1?.value, b1?.value)).toBe(true);
    expect(Object.is(a1?.value, wb.sharedStrings?.[0])).toBe(true);

    const a2 = s1?.cells.get("1:0");
    const b2 = s1?.cells.get("1:1");
    expect(a2?.value).toBe(`항목: ${payload}`);
    expect(Object.is(a2?.value, b2?.value)).toBe(true);

    // Dehydrated cell helper falls back to shared table when value is cleared.
    if (!a1) throw new Error("Expected cell A1 to be defined");
    expect(resolveXlsxCellText({ ...a1, value: "" }, wb.sharedStrings)).toBe(payload);
  });

  it("enforces the real default XLSX_MAX_TOTAL_CELL_CHARS cap at exact boundary", async () => {
    const chunkLen = 50_000;
    const bigStr = "X".repeat(chunkLen);
    const maxCellsExact = Math.floor(XLSX_MAX_TOTAL_CELL_CHARS / chunkLen); // 200
    const ssXml = `<sst><si><t>${bigStr}</t></si></sst>`;

    // Just at cap (200 * 50,000 = 10,000,000) succeeds and preserves content
    const atCapZip = makeWorkbookZip(
      [{ name: "Exact", xml: makeRepeatedSharedRefSheet(maxCellsExact) }],
      ssXml,
    );
    const okWb = await parseXlsxArchive(atCapZip, "at-cap.xlsx");
    expect(okWb.sheets[0]?.cells.size).toBe(maxCellsExact);
    expect(okWb.sheets[0]?.cells.get("0:0")?.value.length).toBe(chunkLen);
    expect(okWb.sheets[0]?.cells.get(`${maxCellsExact - 1}:0`)?.value.length).toBe(chunkLen);

    // Just over cap (201 * 50,000 = 10,050,000) throws VellumError rather than dropping text
    const overCapZip = makeWorkbookZip(
      [{ name: "Over", xml: makeRepeatedSharedRefSheet(maxCellsExact + 1) }],
      ssXml,
    );
    await expect(parseXlsxArchive(overCapZip, "over-cap.xlsx")).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError &&
        err.code === "DOCUMENT_OPEN_FAILED" &&
        err.details?.limit === XLSX_MAX_TOTAL_CELL_CHARS &&
        err.details?.totalChars === (maxCellsExact + 1) * chunkLen,
    );
  });

  it("accounts for total chars across multiple sheets and hidden-column cells", async () => {
    const ssXml = `<sst><si><t>ABCDEFGHIJ</t></si></sst>`; // 10 chars each
    const hiddenColsXml = `<cols><col min="1" max="1" hidden="1"/></cols>`;
    const okMulti = makeWorkbookZip(
      [
        { name: "S1", xml: makeRepeatedSharedRefSheet(3) }, // 30 chars
        { name: "S2", xml: makeRepeatedSharedRefSheet(2, 0, hiddenColsXml) }, // 20 hidden chars = 50
      ],
      ssXml,
    );
    const parsed = await parseXlsxArchive(okMulti, "multi-ok.xlsx", false, {
      maxTotalCellChars: 50,
    });
    expect(parsed.sheets[1]?.hiddenCells?.size).toBe(2);

    const overMulti = makeWorkbookZip(
      [
        { name: "S1", xml: makeRepeatedSharedRefSheet(3) }, // 30 chars
        { name: "S2", xml: makeRepeatedSharedRefSheet(3, 0, hiddenColsXml) }, // 30 hidden chars = 60
      ],
      ssXml,
    );
    await expect(
      parseXlsxArchive(overMulti, "multi-over.xlsx", false, { maxTotalCellChars: 50 }),
    ).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
      details: { totalChars: 60, limit: 50 },
    });

    // Also caps unique sharedStrings.xml character count
    await expect(
      parseXlsxArchive(okMulti, "ss-over.xlsx", false, { maxSharedStringsChars: 5 }),
    ).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
      details: { sharedChars: 10, limit: 5 },
    });
  });

  it("preserves display results for normal workbooks using many shared strings", async () => {
    const uniqueCount = 50;
    const ssItems = Array.from({ length: uniqueCount }, (_, i) => `<si><t>항목-${i}</t></si>`).join(
      "",
    );
    const rowXml = Array.from(
      { length: 200 },
      (_, r) => `<row r="${r + 1}"><c r="A${r + 1}" t="s"><v>${r % uniqueCount}</v></c></row>`,
    ).join("");
    const zip = makeWorkbookZip(
      [{ name: "Normal", xml: `<worksheet><sheetData>${rowXml}</sheetData></worksheet>` }],
      `<sst>${ssItems}</sst>`,
    );
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(
      { kind: "bytes", bytes: zip, fileName: "normal-shared.xlsx", mimeType: "" },
      {},
    );
    expect(info.pageCount).toBe(1);
    const text = await adapter.getPageText(0);
    expect(text.fullText).toContain("항목-0");
    expect(text.fullText).toContain("항목-49");
    expect(text.spans).toHaveLength(200);
    adapter.dispose();
  });
});

describe("Phase 98-4: XLSX page layout time & memory caps (#1688)", () => {
  it("sorts, merges, and deduplicates overlapping and adjacent hidden-column ranges", () => {
    const merged = mergeColHiddenRanges([
      { minCol: 100, maxCol: 200 },
      { minCol: 10, maxCol: 50 },
      { minCol: 51, maxCol: 120 }, // adjacent + overlapping
      { minCol: 300, maxCol: 350 },
      { minCol: 310, maxCol: 320 }, // nested duplicate
    ]);
    expect(merged).toEqual([
      { minCol: 10, maxCol: 200 },
      { minCol: 300, maxCol: 350 },
    ]);
    expect(countUniqueHiddenCols(new Set([5, 15, 200, 351]), merged)).toBe(244);

    // parseColMeta produces merged ranges and exact deduplicated hiddenColCount
    const colXml = `<cols>
      <col min="101" max="300" hidden="1"/>
      <col min="1" max="200" hidden="1"/>
      <col min="301" max="400" hidden="1"/>
      <col min="50" max="60" hidden="1"/>
    </cols>`;
    const meta = parseColMeta(colXml);
    expect(meta.hiddenRanges).toEqual([{ minCol: 0, maxCol: 399 }]);
    expect(meta.hiddenColCount).toBe(400);
    expect(isColHidden(meta.hiddenCols, meta.hiddenRanges, 0)).toBe(true);
    expect(isColHidden(meta.hiddenCols, meta.hiddenRanges, 399)).toBe(true);
    expect(isColHidden(meta.hiddenCols, meta.hiddenRanges, 400)).toBe(false);
  });

  it("avoids rescanning hidden-column ranges per column using deterministic probe counters", () => {
    const rawOverlapping = Array.from({ length: 500 }, (_, i) => ({
      minCol: 10 + (i % 20),
      maxCol: 4_500 + (i % 30),
    }));
    const overlapSheet: XlsxSheet = {
      name: "OverlapHidden",
      rows: 10,
      cols: 5_000,
      cells: new Map(),
      merges: [],
      colWidths: new Map(),
      hiddenColRanges: rawOverlapping,
    };
    const overlapColLayout = computeXlsxColumnLayout(overlapSheet);
    expect(overlapColLayout.rawHiddenRangeCount).toBe(500);
    expect(overlapColLayout.mergedHiddenRangeCount).toBe(1);
    // Naive rescan would be 500 * 4650 = 2,325,000 probes; merged cursor is <= 2 * cols
    expect(overlapColLayout.hiddenRangeProbes).toBeLessThanOrEqual(overlapSheet.cols * 2);

    const disjointRanges = Array.from({ length: 200 }, (_, i) => ({
      minCol: i * 10 + 1,
      maxCol: i * 10 + 8,
    }));
    const disjointSheet: XlsxSheet = {
      name: "DisjointHidden",
      rows: 10,
      cols: 2_500,
      cells: new Map(),
      merges: [],
      colWidths: new Map(),
      hiddenColRanges: disjointRanges,
    };
    const disjointLayout = computeXlsxColumnLayout(disjointSheet);
    expect(disjointLayout.mergedHiddenRangeCount).toBe(200);
    expect(disjointLayout.hiddenRangeProbes).toBeLessThanOrEqual(
      disjointSheet.cols * 2 + disjointLayout.mergedHiddenRangeCount,
    );
  });

  it("normalizes overlapping colWidthRanges preserving first-match-wins semantics", () => {
    const input = [
      { minCol: 10, maxCol: 50, width: 80 },
      { minCol: 0, maxCol: 30, width: 120 },
      { minCol: 40, maxCol: 80, width: 60 },
    ];
    const normalized = normalizeColWidthRangesForSweep(input);
    const sheet: XlsxSheet = {
      name: "Widths",
      rows: 1,
      cols: 90,
      cells: new Map(),
      merges: [],
      colWidths: new Map(),
      colWidthRanges: input,
    };
    const colLayout = computeXlsxColumnLayout(sheet);
    for (let c = 0; c < 90; c++) {
      expect(colLayout.colWidths[c]).toBe(resolveXlsxColWidth(sheet, c, 104));
      const matched = normalized.find((r) => c >= r.minCol && c <= r.maxCol);
      expect(colLayout.colWidths[c]).toBe(matched ? matched.width : 104);
    }
  });

  it("computes column layout exactly once per sheet and shares it across all pages", async () => {
    const makeSheetWithBreaks = (rowCount: number) => {
      const breaks = Array.from({ length: 2 }, (_, i) => `<brk id="${(i + 1) * 40}" man="1"/>`);
      return `<worksheet>
        <cols><col min="2" max="120" hidden="1"/></cols>
        <sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>top</t></is></c></row>
          <row r="${rowCount}"><c r="A${rowCount}" t="inlineStr"><is><t>end</t></is></c></row></sheetData>
        <rowBreaks count="${breaks.length}" manualBreakCount="${breaks.length}">${breaks.join("")}</rowBreaks>
      </worksheet>`;
    };
    const zip = makeWorkbookZip([
      { name: "Sheet1", xml: makeSheetWithBreaks(120) },
      { name: "Sheet2", xml: makeSheetWithBreaks(120) },
      { name: "Sheet3", xml: makeSheetWithBreaks(120) },
    ]);
    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(
      { kind: "bytes", bytes: zip, fileName: "multi-page.xlsx", mimeType: "" },
      {},
    );
    expect(info.pageCount).toBe(9);
    const stats = adapter.getLastLayoutStats();
    expect(stats.totalPages).toBe(9);
    expect(stats.columnLayoutComputes).toBe(3);
    expect(adapter.getHiddenContentSummary().hiddenColCount).toBe(3 * 119);
    adapter.dispose();
  });

  it("enforces document-wide total page-count cap across multiple sheets (just-below & just-over)", async () => {
    const makePrintSheet = (pageCount: number) => {
      const endRow = pageCount * 40;
      const breaks = Array.from(
        { length: pageCount - 1 },
        (_, i) => `<brk id="${(i + 1) * 40}" man="1"/>`,
      ).join("");
      return `<worksheet><sheetData><row r="${endRow}"><c r="A${endRow}"><v>1</v></c></row></sheetData><rowBreaks>${breaks}</rowBreaks></worksheet>`;
    };

    // Real default cap: XLSX_MAX_TOTAL_PAGES = 2000 across 4 sheets (500 pages each)
    const exactZip = makeWorkbookZip([
      { name: "S1", xml: makePrintSheet(500) },
      { name: "S2", xml: makePrintSheet(500) },
      { name: "S3", xml: makePrintSheet(500) },
      { name: "S4", xml: makePrintSheet(500) },
    ]);
    const adapter = new XlsxDocumentAdapter();
    const okInfo = await adapter.load(
      { kind: "bytes", bytes: exactZip, fileName: "pages-exact.xlsx", mimeType: "" },
      {},
    );
    expect(okInfo.pageCount).toBe(XLSX_MAX_TOTAL_PAGES);
    expect(adapter.getLastLayoutStats().columnLayoutComputes).toBe(4);

    // Just over cap (2001 pages) fails fast with VellumError
    const overZip = makeWorkbookZip([
      { name: "S1", xml: makePrintSheet(500) },
      { name: "S2", xml: makePrintSheet(500) },
      { name: "S3", xml: makePrintSheet(500) },
      { name: "S4", xml: makePrintSheet(501) },
    ]);
    await expect(
      adapter.load(
        { kind: "bytes", bytes: overZip, fileName: "pages-over.xlsx", mimeType: "" },
        {},
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError &&
        err.code === "DOCUMENT_OPEN_FAILED" &&
        err.details?.limit === XLSX_MAX_TOTAL_PAGES &&
        err.details?.totalPages === XLSX_MAX_TOTAL_PAGES + 1,
    );
    adapter.dispose();
  });

  it("enforces document-wide layout work cap across multiple sheets (just-below & just-over)", async () => {
    const zip = makeWorkbookZip([
      {
        name: "S1",
        xml: `<worksheet><cols><col min="1" max="100" hidden="1"/></cols><sheetData><row r="10"><c r="A10"><v>1</v></c></row></sheetData></worksheet>`,
      },
      {
        name: "S2",
        xml: `<worksheet><cols><col min="1" max="100" hidden="1"/></cols><sheetData><row r="10"><c r="A10"><v>2</v></c></row></sheetData></worksheet>`,
      },
    ]);
    const probeAdapter = new XlsxDocumentAdapter();
    await probeAdapter.load(
      { kind: "bytes", bytes: zip, fileName: "work-probe.xlsx", mimeType: "" },
      {},
    );
    const exactWork = probeAdapter.getLastLayoutStats().layoutWork;
    expect(exactWork).toBeGreaterThan(0);

    // Exact boundary succeeds
    const exactAdapter = new XlsxDocumentAdapter(undefined, { maxTotalLayoutWork: exactWork });
    const info = await exactAdapter.load(
      { kind: "bytes", bytes: zip, fileName: "work-exact.xlsx", mimeType: "" },
      {},
    );
    expect(info.pageCount).toBe(2);

    // Just over boundary throws VellumError
    const overAdapter = new XlsxDocumentAdapter(undefined, { maxTotalLayoutWork: exactWork - 1 });
    await expect(
      overAdapter.load({ kind: "bytes", bytes: zip, fileName: "work-over.xlsx", mimeType: "" }, {}),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof VellumError &&
        err.code === "DOCUMENT_OPEN_FAILED" &&
        err.details?.limit === exactWork - 1,
    );
    probeAdapter.dispose();
    exactAdapter.dispose();
    overAdapter.dispose();
  });

  it("preserves rendering layout and text spans for normal sheets with hidden columns and large rows", async () => {
    const zip = makeWorkbookZip([
      {
        name: "HiddenDemo",
        xml: `<worksheet>
          <cols>
            <col min="2" max="2" hidden="1"/>
            <col min="4" max="80" hidden="1"/>
            <col min="1" max="1" width="18"/>
          </cols>
          <sheetData>
            <row r="1"><c r="A1" t="inlineStr"><is><t>VisibleA</t></is></c><c r="B1" t="inlineStr"><is><t>SecretB</t></is></c><c r="C1" t="inlineStr"><is><t>VisibleC</t></is></c><c r="CC1" t="inlineStr"><is><t>VisibleCC</t></is></c></row>
            <row r="900"><c r="A900" t="inlineStr"><is><t>Tail900</t></is></c></row>
          </sheetData>
        </worksheet>`,
      },
    ]);
    const wb = await parseXlsxArchive(zip, "hidden-demo.xlsx");
    const sheet = wb.sheets[0];
    if (!sheet) throw new Error("Expected sheet 0 to be defined");
    expect(wb.hiddenSummary.hiddenColCount).toBe(78);
    expect(sheet.hiddenCells?.get("0:1")?.value).toBe("SecretB");

    const layout = computeXlsxGridLayout(sheet, 0, 400);
    expect(layout.colWidths[1]).toBe(0);
    expect(layout.colWidths[3]).toBe(0);
    expect(layout.colWidths[79]).toBe(0);
    expect(layout.colWidths[80]).toBeGreaterThan(0);
    const { fullText } = buildXlsxPageSpans(sheet, layout);
    expect(fullText).toContain("VisibleA");
    expect(fullText).toContain("VisibleC");
    expect(fullText).toContain("VisibleCC");
    expect(fullText).not.toContain("SecretB");

    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(
      { kind: "bytes", bytes: zip, fileName: "hidden-demo.xlsx", mimeType: "" },
      {},
    );
    expect(info.pageCount).toBe(3); // 900 rows / 400 rows per page
    expect(adapter.getLastLayoutStats().columnLayoutComputes).toBe(1);
    const lastPage = await adapter.getPageText(2);
    expect(lastPage.fullText).toContain("Tail900");
    adapter.dispose();
  });
});
