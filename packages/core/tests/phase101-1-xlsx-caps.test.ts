import { describe, expect, it } from "vitest";
import {
  XLSX_MAX_ANCHOR_EMPTY_PAGES,
  XLSX_MAX_COLS,
  XLSX_MAX_MERGE_SPAN_CELLS,
  XLSX_MAX_MERGES_PER_SHEET,
  XLSX_MAX_NUMFMT_FRAC_DIGITS,
  XLSX_MAX_NUMFMT_INT_DIGITS,
  XLSX_MAX_NUMFMT_LENGTH,
  XLSX_MAX_ROWS,
  XLSX_MAX_TOTAL_CELLS,
  XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET,
} from "../src/adapters/office-limits.js";
import { tryParseXlsxSheetWithWasm } from "../src/adapters/office-wasm-helpers.js";
import { XlsxDocumentAdapter } from "../src/adapters/xlsx/xlsx-adapter.js";
import {
  formatXlsxNumber,
  formatXlsxText,
  parseXlsxStyles,
} from "../src/adapters/xlsx/xlsx-format.js";
import { filterAndCapSheetMerges } from "../src/adapters/xlsx/xlsx-merge-caps.js";
import {
  createNumFmtScanStats,
  validateXlsxNumFmtCode,
} from "../src/adapters/xlsx/xlsx-numfmt-limits.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";
import { type OoxmlWasmExports, setOfficeWasmModule } from "../src/worker/office-wasm-bridge.js";

const enc = new TextEncoder();

function buildStoredZip(files: Array<{ name: string; content: string }>): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const dataBytes = enc.encode(file.content);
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

function makeZip(extraFiles: Array<{ name: string; content: string }>): Uint8Array {
  const hasWb = extraFiles.some((f) => f.name === "xl/workbook.xml");
  const hasRels = extraFiles.some((f) => f.name === "xl/_rels/workbook.xml.rels");
  const base: Array<{ name: string; content: string }> = [];
  if (!hasWb) {
    base.push({
      name: "xl/workbook.xml",
      content: `<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    });
  }
  if (!hasRels) {
    base.push({
      name: "xl/_rels/workbook.xml.rels",
      content: `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    });
  }
  return buildStoredZip([...base, ...extraFiles]);
}

describe("Phase 101-1 (#1388): XLSX number format length and digit caps", () => {
  it("rejects format codes exceeding Excel 255-char length and int/frac digit caps", () => {
    expect(XLSX_MAX_NUMFMT_LENGTH).toBe(255);
    expect(XLSX_MAX_NUMFMT_INT_DIGITS).toBe(30);
    expect(XLSX_MAX_NUMFMT_FRAC_DIGITS).toBe(30);

    const exactLen = "0".repeat(30) + ".".concat("0".repeat(30)) + '"'.concat("a".repeat(192), '"');
    expect(exactLen.length).toBe(255);
    expect(validateXlsxNumFmtCode(exactLen).valid).toBe(true);

    const overLen = `${"0".repeat(256)}`;
    const lenStats = createNumFmtScanStats();
    const lenRes = validateXlsxNumFmtCode(overLen, 255, 30, 30, lenStats);
    expect(lenRes).toMatchObject({ valid: false, reason: "length", scannedChars: 0 });
    expect(lenStats.rejected).toBe(1);

    const overInt = "0".repeat(31);
    expect(validateXlsxNumFmtCode(overInt)).toMatchObject({
      valid: false,
      reason: "int-digits",
      intDigits: 31,
    });

    const overFrac = `0.${"0".repeat(31)}`;
    expect(validateXlsxNumFmtCode(overFrac)).toMatchObject({
      valid: false,
      reason: "frac-digits",
      fracDigits: 31,
    });

    // Literals inside quotes/brackets do not count toward digit caps
    const quotedDigits = `"${"0".repeat(50)}"0.00`;
    expect(validateXlsxNumFmtCode(quotedDigits).valid).toBe(true);
  });

  it("falls back to default display for over-limit cells only and opens workbook cleanly", async () => {
    const longFmt = `"${"X".repeat(300)}"0.00`;
    const manyFrac = `0.${"0".repeat(40)}`;
    const stylesXml = `<styleSheet>
      <numFmts>
        <numFmt numFmtId="164" formatCode="#,##0.00"/>
        <numFmt numFmtId="165" formatCode="${longFmt.replace(/"/g, "&quot;")}"/>
        <numFmt numFmtId="166" formatCode="${manyFrac}"/>
        <numFmt numFmtId="167" formatCode="@&quot;${"T".repeat(260)}&quot;"/>
      </numFmts>
      <fonts><font/></fonts><fills><fill/></fills><borders><border/></borders>
      <cellXfs>
        <xf numFmtId="0"/>
        <xf numFmtId="164"/>
        <xf numFmtId="165"/>
        <xf numFmtId="166"/>
        <xf numFmtId="167"/>
      </cellXfs>
    </styleSheet>`;

    const sheetXml = `<worksheet><sheetData>
      <row r="1">
        <c r="A1" s="1"><v>1234.5</v></c>
        <c r="B1" s="2"><v>9876.5</v></c>
        <c r="C1" s="3"><v>3.14159</v></c>
        <c r="D1" s="4" t="inlineStr"><is><t>Hello</t></is></c>
      </row>
    </sheetData></worksheet>`;

    const wb = await parseXlsxArchive(
      makeZip([
        { name: "xl/styles.xml", content: stylesXml },
        { name: "xl/worksheets/sheet1.xml", content: sheetXml },
      ]),
      "numfmt-caps.xlsx",
    );
    const sheet = wb.sheets[0];
    expect(sheet?.cells.get("0:0")?.value).toBe("1,234.50");
    expect(sheet?.cells.get("0:1")?.value).toBe("9876.5");
    expect(sheet?.cells.get("0:2")?.value).toBe("3.14159");
    expect(sheet?.cells.get("0:3")?.value).toBe("Hello");
    expect(wb.warnings?.some((w) => w.includes("number format"))).toBe(true);

    // Direct formatter calls also enforce caps and fall back per cell
    const directCustom = new Map<number, string>([
      [164, "#,##0.00"],
      [165, `0.${"0".repeat(500)}`],
      [166, `${"A".repeat(300)}@`],
    ]);
    expect(formatXlsxNumber("1234.5", 164, directCustom)).toBe("1,234.50");
    expect(formatXlsxNumber("1234.5", 165, directCustom)).toBe("1234.5");
    expect(formatXlsxText("plain", 166, directCustom).text).toBe("plain");
  });

  it("performs deterministic O(1) rejection work for many cells sharing long format codes", async () => {
    const hugeFmt = `"${"Z".repeat(20_000)}"0.00`;
    const stylesXml = `<styleSheet>
      <numFmts><numFmt numFmtId="164" formatCode="${hugeFmt.replace(/"/g, "&quot;")}"/></numFmts>
      <fonts><font/></fonts><fills><fill/></fills><borders><border/></borders>
      <cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>
    </styleSheet>`;
    const styles = parseXlsxStyles(stylesXml);
    expect(styles.rejectedNumFmtCount).toBe(1);
    expect(styles.customFormats.has(164)).toBe(false);

    const stats = createNumFmtScanStats();
    // Even calling validate directly 500 times on a 20,000-char format performs 0 char scans
    for (let i = 0; i < 500; i++) {
      expect(validateXlsxNumFmtCode(hugeFmt, 255, 30, 30, stats).valid).toBe(false);
    }
    expect(stats.checks).toBe(500);
    expect(stats.rejected).toBe(500);
    expect(stats.scannedChars).toBe(0);

    const rows = Array.from(
      { length: 500 },
      (_, r) => `<row r="${r + 1}"><c r="A${r + 1}" s="1"><v>${r}.5</v></c></row>`,
    ).join("");
    const wb = await parseXlsxArchive(
      makeZip([
        { name: "xl/styles.xml", content: stylesXml },
        {
          name: "xl/worksheets/sheet1.xml",
          content: `<worksheet><sheetData>${rows}</sheetData></worksheet>`,
        },
      ]),
      "many-long-fmt.xlsx",
    );
    expect(wb.sheets[0]?.cells.size).toBe(500);
    expect(wb.sheets[0]?.cells.get("499:0")?.value).toBe("499.5");
  });
});

describe("Phase 101-1 (#1391): XLSX image/chart anchor Excel bounds and empty-page cap", () => {
  it("skips out-of-range and excessive-empty-page images/charts while keeping in-bounds items", async () => {
    const chartXml = `<c:chartSpace><c:chart><c:plotArea><c:barChart>
      <c:ser><c:tx><c:v>Sales</c:v></c:tx><c:cat><c:strLit><c:pt idx="0"><c:v>Q1</c:v></c:pt></c:strLit></c:cat>
      <c:val><c:numLit><c:pt idx="0"><c:v>42</c:v></c:pt></c:numLit></c:val></c:ser>
    </c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const drawingXml = `<xdr:wsDr>
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>0</xdr:col><xdr:row>1</xdr:row></xdr:from>
        <xdr:to><xdr:col>3</xdr:col><xdr:row>6</xdr:row></xdr:to>
        <xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></xdr:graphicFrame>
      </xdr:twoCellAnchor>
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>1</xdr:col><xdr:row>2</xdr:row></xdr:from>
        <xdr:to><xdr:col>2</xdr:col><xdr:row>5</xdr:row></xdr:to>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rIdImg"/></xdr:blipFill></xdr:pic>
      </xdr:twoCellAnchor>
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>${XLSX_MAX_COLS + 10}</xdr:col><xdr:row>1</xdr:row></xdr:from>
        <xdr:to><xdr:col>${XLSX_MAX_COLS + 12}</xdr:col><xdr:row>4</xdr:row></xdr:to>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rIdImg"/></xdr:blipFill></xdr:pic>
      </xdr:twoCellAnchor>
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>0</xdr:col><xdr:row>${XLSX_MAX_ROWS + 5}</xdr:row></xdr:from>
        <xdr:to><xdr:col>2</xdr:col><xdr:row>${XLSX_MAX_ROWS + 8}</xdr:row></xdr:to>
        <xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rIdChart"/></a:graphicData></a:graphic></xdr:graphicFrame>
      </xdr:twoCellAnchor>
      <xdr:twoCellAnchor>
        <xdr:from><xdr:col>0</xdr:col><xdr:row>50000</xdr:row></xdr:from>
        <xdr:to><xdr:col>2</xdr:col><xdr:row>50010</xdr:row></xdr:to>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rIdImg"/></xdr:blipFill></xdr:pic>
      </xdr:twoCellAnchor>
    </xdr:wsDr>`;

    const zip = makeZip([
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Data</t></is></c></row></sheetData><drawing r:id="rIdDraw"/></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        content: `<Relationships><Relationship Id="rIdDraw" Target="../drawings/drawing1.xml"/></Relationships>`,
      },
      { name: "xl/drawings/drawing1.xml", content: drawingXml },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        content: `<Relationships>
          <Relationship Id="rIdChart" Target="../charts/chart1.xml"/>
          <Relationship Id="rIdImg" Target="../media/image1.png"/>
        </Relationships>`,
      },
      { name: "xl/charts/chart1.xml", content: chartXml },
      { name: "xl/media/image1.png", content: "PNG" },
    ]);

    const wb = await parseXlsxArchive(zip, "anchor-bounds.xlsx");
    const sheet = wb.sheets[0];
    expect(sheet?.charts).toHaveLength(1);
    expect(sheet?.images).toHaveLength(1);
    expect(sheet?.rows).toBeLessThanOrEqual((1 + XLSX_MAX_ANCHOR_EMPTY_PAGES) * 400);
    expect(
      wb.warnings?.filter((w) => w.includes("exceeds Excel limits")).length,
    ).toBeGreaterThanOrEqual(2);
    expect(wb.warnings?.some((w) => w.includes("empty-page expansion cap"))).toBe(true);

    const adapter = new XlsxDocumentAdapter();
    const info = await adapter.load(
      { kind: "bytes", bytes: zip, fileName: "anchor-bounds.xlsx", mimeType: "" },
      {},
    );
    expect(info.pageCount).toBe(1);
    adapter.dispose();
  });

  it("rejects negative absoluteAnchor positions with a warning", async () => {
    const drawingXml = `<xdr:wsDr>
      <xdr:absoluteAnchor>
        <xdr:pos x="-95250" y="9525"/>
        <xdr:ext cx="952500" cy="952500"/>
        <xdr:pic><xdr:blipFill><a:blip r:embed="rIdImg"/></xdr:blipFill></xdr:pic>
      </xdr:absoluteAnchor>
    </xdr:wsDr>`;
    const zip = makeZip([
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><drawing r:id="rIdDraw"/></worksheet>`,
      },
      {
        name: "xl/worksheets/_rels/sheet1.xml.rels",
        content: `<Relationships><Relationship Id="rIdDraw" Target="../drawings/drawing1.xml"/></Relationships>`,
      },
      { name: "xl/drawings/drawing1.xml", content: drawingXml },
      {
        name: "xl/drawings/_rels/drawing1.xml.rels",
        content: `<Relationships><Relationship Id="rIdImg" Target="../media/image1.png"/></Relationships>`,
      },
      { name: "xl/media/image1.png", content: "PNG" },
    ]);
    const wb = await parseXlsxArchive(zip, "neg-anchor.xlsx");
    expect(wb.sheets[0]?.images).toBeUndefined();
    expect(wb.warnings?.some((w) => w.includes("exceeds Excel limits"))).toBe(true);
  });
});

describe("Phase 101-1 (#1392): XLSX merge caps, overlap deduplication, and hidden-column cell budget", () => {
  it("deduplicates exact/overlapping merges and caps total effective merged cells with warnings", async () => {
    expect(XLSX_MAX_TOTAL_MERGED_CELLS_PER_SHEET).toBe(200_000);
    expect(XLSX_MAX_MERGE_SPAN_CELLS).toBe(50_000);
    expect(XLSX_MAX_MERGES_PER_SHEET).toBe(20_000);

    // Overlap dedup + exact dedup + total cap (5 * 50,000 capped -> accepts 4, omits 1)
    const filtered = filterAndCapSheetMerges([
      { startRow: 0, startCol: 0, endRow: 999, endCol: 49 }, // 50,000
      { startRow: 0, startCol: 0, endRow: 999, endCol: 49 }, // exact duplicate
      { startRow: 500, startCol: 10, endRow: 1200, endCol: 60 }, // partial overlap
      { startRow: 1000, startCol: 0, endRow: 1999, endCol: 49 }, // 50,000 (total 100,000)
      { startRow: 2000, startCol: 0, endRow: 2999, endCol: 49 }, // 50,000 (total 150,000)
      { startRow: 3000, startCol: 0, endRow: 3999, endCol: 49 }, // 50,000 (total 200,000)
      { startRow: 4000, startCol: 0, endRow: 4999, endCol: 49 }, // omitted (would be 250,000)
    ]);
    expect(filtered.merges).toHaveLength(4);
    expect(filtered.totalMergedCells).toBe(200_000);
    expect(filtered.overlappingMergeCount).toBe(2);
    expect(filtered.omittedMergeCount).toBe(1);

    const xml = `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData><mergeCells>
      <mergeCell ref="A1:AX1000"/>
      <mergeCell ref="A1:AX1000"/>
      <mergeCell ref="K501:BI1201"/>
      <mergeCell ref="A1001:AX2000"/>
      <mergeCell ref="A2001:AX3000"/>
      <mergeCell ref="A3001:AX4000"/>
      <mergeCell ref="A4001:AX5000"/>
    </mergeCells></worksheet>`;
    const wb = await parseXlsxArchive(
      makeZip([{ name: "xl/worksheets/sheet1.xml", content: xml }]),
      "merge-caps.xlsx",
    );
    expect(wb.sheets[0]?.merges).toHaveLength(4);
    expect(wb.warnings?.some((w) => w.includes("duplicate or overlapping merge"))).toBe(true);
    expect(wb.warnings?.some((w) => w.includes("omitted 1 merge"))).toBe(true);
  });

  it("includes hidden-column cells inside total cell count cap (single & multi-sheet, TS path)", async () => {
    // Single sheet: 199,995 hidden-column cells + 10 visible cells -> 5 visible kept, 5 omitted
    const singleHidden = XLSX_MAX_TOTAL_CELLS - 5;
    const singleRows: string[] = [];
    for (let r = 0; r < singleHidden; r++) {
      singleRows.push(`<row r="${r + 1}"><c r="A${r + 1}"><v>1</v></c></row>`);
    }
    for (let r = 0; r < 10; r++) {
      singleRows.push(
        `<row r="${singleHidden + r + 1}"><c r="B${singleHidden + r + 1}"><v>${r}</v></c></row>`,
      );
    }
    const singleWb = await parseXlsxArchive(
      makeZip([
        {
          name: "xl/worksheets/sheet1.xml",
          content: `<worksheet><cols><col min="1" max="1" hidden="1"/></cols><sheetData>${singleRows.join("")}</sheetData></worksheet>`,
        },
      ]),
      "single-hidden-cap.xlsx",
    );
    expect(singleWb.sheets[0]?.hiddenCells?.size).toBe(singleHidden);
    expect(singleWb.sheets[0]?.cells.size).toBe(5);
    expect(singleWb.sheets[0]?.omittedCellCount).toBe(5);
    expect(singleWb.warnings?.some((w) => w.includes("omitted 5 cell(s)"))).toBe(true);

    // Multi-sheet: Sheet 1 has 100,000 hidden-column cells (consumes its half); Sheet 2 has 100,005 visible -> 5 omitted
    const half = Math.floor(XLSX_MAX_TOTAL_CELLS / 2);
    const s1Rows: string[] = [];
    for (let r = 0; r < half; r++) {
      s1Rows.push(`<row r="${r + 1}"><c r="A${r + 1}"><v>1</v></c></row>`);
    }
    const s2Rows: string[] = [];
    for (let r = 0; r < half + 5; r++) {
      s2Rows.push(`<row r="${r + 1}"><c r="A${r + 1}"><v>2</v></c></row>`);
    }
    const multiWb = await parseXlsxArchive(
      makeZip([
        {
          name: "xl/workbook.xml",
          content: `<workbook><sheets>
            <sheet name="HiddenHeavy" sheetId="1" r:id="rId1"/>
            <sheet name="VisibleTail" sheetId="2" r:id="rId2"/>
          </sheets></workbook>`,
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          content: `<Relationships>
            <Relationship Id="rId1" Target="worksheets/sheet1.xml"/>
            <Relationship Id="rId2" Target="worksheets/sheet2.xml"/>
          </Relationships>`,
        },
        {
          name: "xl/worksheets/sheet1.xml",
          content: `<worksheet><cols><col min="1" max="1" hidden="1"/></cols><sheetData>${s1Rows.join("")}</sheetData></worksheet>`,
        },
        {
          name: "xl/worksheets/sheet2.xml",
          content: `<worksheet><sheetData>${s2Rows.join("")}</sheetData></worksheet>`,
        },
      ]),
      "multi-hidden-cap.xlsx",
    );
    expect(multiWb.sheets[0]?.hiddenCells?.size).toBe(half);
    expect(multiWb.sheets[0]?.cells.size).toBe(0);
    expect(multiWb.sheets[1]?.cells.size).toBe(half);
    expect(multiWb.sheets[1]?.omittedCellCount).toBe(5);
    expect(multiWb.warnings?.some((w) => w.includes("omitted 5 cell(s)"))).toBe(true);
  }, 30_000);

  it("enforces matching merge caps, warnings, and hidden-column accounting on the WASM helper path", () => {
    const fakePayload = {
      rows: 2,
      cols: 2,
      cells: [
        { row: 0, col: 0, ref: "A1", value: "secret", rawType: "s" },
        { row: 0, col: 1, ref: "B1", value: "visible", rawType: "s" },
      ],
      merges: [
        { startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
        { startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
      ],
      truncatedCells: false,
      omittedCellCount: 0,
      omittedMergeCount: 1,
      overlappingMergeCount: 0,
    };
    const paddedXml = `<worksheet>${" ".repeat(70_000)}</worksheet>`;
    const jsonBytes = enc.encode(JSON.stringify(fakePayload));
    let nextPtr = 16;
    const mockMod: OoxmlWasmExports = {
      // biome-ignore lint/style/useNamingConvention: Emscripten runtime export
      HEAPU8: new Uint8Array(paddedXml.length + jsonBytes.length + 4096),
      _malloc: (size: number) => {
        const ptr = nextPtr;
        nextPtr += size;
        return ptr;
      },
      _free: () => {},
      // biome-ignore lint/style/useNamingConvention: Emscripten runtime export
      UTF8ToString: () => JSON.stringify(fakePayload),
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_free_string: () => {},
      // biome-ignore lint/style/useNamingConvention: Rust C ABI export
      _vellum_rs_parse_xlsx_sheet_xml: () => 16,
    };
    setOfficeWasmModule(mockMod);
    try {
      const res = tryParseXlsxSheetWithWasm(
        "WasmSheet",
        paddedXml,
        [],
        { xfs: [], customFormats: new Map() },
        false,
        10,
        {
          widths: new Map(),
          widthRanges: [],
          hiddenCols: new Set([0]),
          hiddenRanges: [],
        },
      );
      expect(res).not.toBeNull();
      // Both hidden-column cell A1 and visible cell B1 count toward usedCells
      expect(res?.usedCells).toBe(2);
      expect(res?.sheet.hiddenCells?.size).toBe(1);
      expect(res?.sheet.cells.size).toBe(1);
      // Overlap dedup + WASM omission warnings both surface
      expect(res?.sheet.merges).toHaveLength(1);
      expect(res?.warnings.some((w) => w.includes("duplicate or overlapping merge"))).toBe(true);
      expect(res?.warnings.some((w) => w.includes("omitted 1 merge"))).toBe(true);
    } finally {
      setOfficeWasmModule(null);
    }
  });
});
