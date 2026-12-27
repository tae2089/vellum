import { describe, expect, it, vi } from "vitest";
import {
  clampNumberingText,
  createDocxNumberingState,
  DOCX_MAX_LIST_MARKER_LENGTH,
  DOCX_MAX_LVL_TEXT_LENGTH,
  formatNumValue,
  parseNumbering,
  resolveDocxListMarker,
} from "../src/adapters/docx/docx-numbering.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import type { ZipEntryMeta } from "../src/adapters/office-zip.js";
import {
  clampPptxStartAt,
  formatPptxAutoNumber,
  PPTX_MAX_ROMAN_NUM,
  PPTX_MAX_START_AT,
  PPTX_MIN_START_AT,
} from "../src/adapters/pptx/pptx-autonum.js";
import {
  clampPptxTableSpan,
  collectSlidePaths,
  PPTX_MAX_SLIDES,
  PPTX_MAX_TABLE_CELLS,
  parseGraphicTable,
} from "../src/adapters/pptx/pptx-helpers.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { summarizePptxSpeakerNotes } from "../src/adapters/pptx/pptx-share-summary.js";
import { drawPptxTable, pushPptxTableSpans } from "../src/adapters/pptx/pptx-table-render.js";
import { parsePptxParagraph } from "../src/adapters/pptx/pptx-text-parse.js";
import type { PptxThemeColors } from "../src/adapters/pptx/pptx-theme.js";
import type { PptxTable } from "../src/adapters/pptx/pptx-types.js";
import { VellumError } from "../src/errors.js";

const enc = new TextEncoder();

const TEST_THEME: PptxThemeColors = new Map([
  ["dk1", "#000000"],
  ["lt1", "#ffffff"],
  ["accent1", "#2563eb"],
]);

function makeMockCtx() {
  const fills: Array<{ x: number; y: number; w: number; h: number }> = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    font: "",
    textBaseline: "",
    textAlign: "",
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fills.push({ x, y, w, h });
    }),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, fills };
}

function makeSlideXml(label: string): string {
  return `<p:sld showMasterSp="0"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1" name="T"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="635000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:t>${label}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
}

function makeZipEntries(count: number): ZipEntryMeta[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `ppt/slides/slide${i + 1}.xml`,
    method: 0,
    compressedSize: 10,
    uncompressedSize: 10,
    localHeaderOffset: 0,
    crc32: 0,
  }));
}

describe("Phase 101-2 #1389: PPTX table merge & cell count caps", () => {
  it("clamps horizontal and vertical spans to remaining columns/rows and normalizes invalid values", () => {
    expect(clampPptxTableSpan(undefined, 0, 3)).toBe(1);
    expect(clampPptxTableSpan(Number.NaN, 0, 3)).toBe(1);
    expect(clampPptxTableSpan(Number.POSITIVE_INFINITY, 0, 3)).toBe(1);
    expect(clampPptxTableSpan(0, 0, 3)).toBe(1);
    expect(clampPptxTableSpan(-5, 0, 3)).toBe(1);
    expect(clampPptxTableSpan(2, 0, 3)).toBe(2);
    expect(clampPptxTableSpan(999, 0, 3)).toBe(3);
    expect(clampPptxTableSpan(999, 1, 3)).toBe(2);
    expect(clampPptxTableSpan(999, 2, 3)).toBe(1);
  });

  it("clamps oversized gridSpan/rowSpan during parseGraphicTable while keeping valid merges", () => {
    const xml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="1270000"/><a:gridCol w="1270000"/></a:tblGrid>
      <a:tr h="381000">
        <a:tc gridSpan="99999" rowSpan="88888"><a:txBody><a:p><a:r><a:t>Oversized</a:t></a:r></a:p></a:txBody></a:tc>
        <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
        <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
      </a:tr>
      <a:tr h="381000">
        <a:tc vMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
        <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Normal2</a:t></a:r></a:p></a:txBody></a:tc>
        <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
      </a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const tbl = parseGraphicTable(xml, { x: 10, y: 20, width: 300, height: 60 }, TEST_THEME);
    expect(tbl).not.toBeNull();
    expect(tbl?.cells?.[0]?.[0]?.colSpan).toBe(3);
    expect(tbl?.cells?.[0]?.[0]?.rowSpan).toBe(2);
    expect(tbl?.cells?.[1]?.[1]?.colSpan).toBe(2);
    expect(tbl?.cells?.[1]?.[1]?.rowSpan).toBeUndefined();
  });

  it("caps total cell count per PPTX table with VellumError", () => {
    const oversizedCols = `<a:gridCol w="1000"/>`.repeat(PPTX_MAX_TABLE_CELLS + 1);
    const colBombXml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblGrid>${oversizedCols}</a:tblGrid>
      <a:tr h="381000"><a:tc><a:txBody><a:p><a:r><a:t>A</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    expect(() =>
      parseGraphicTable(colBombXml, { x: 0, y: 0, width: 300, height: 100 }, TEST_THEME),
    ).toThrow(VellumError);

    const gridCols = `<a:gridCol w="1000"/>`.repeat(101);
    const oneRow = `<a:tr h="1000"><a:tc><a:txBody><a:p><a:r><a:t>A</a:t></a:r></a:p></a:txBody></a:tc></a:tr>`;
    const matrixBombXml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblGrid>${gridCols}</a:tblGrid>
      ${oneRow.repeat(100)}
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    try {
      parseGraphicTable(matrixBombXml, { x: 0, y: 0, width: 300, height: 100 }, TEST_THEME);
      expect.unreachable("Expected matrix cell limit VellumError");
    } catch (err) {
      expect(err).toBeInstanceOf(VellumError);
      expect((err as VellumError).code).toBe("DOCUMENT_OPEN_FAILED");
    }
  });

  it("uses identical clamped dimensions in drawPptxTable and pushPptxTableSpans", () => {
    const table: PptxTable = {
      x: 10,
      y: 20,
      width: 300,
      height: 90,
      colWidths: [100, 100, 100],
      rowHeights: [30, 30, 30],
      rows: [
        ["Merged", "", ""],
        ["", "Mid", ""],
        ["", "", "End"],
      ],
      cells: [
        [
          { text: "Merged", colSpan: 99_999_999, rowSpan: 2 },
          { text: "", hMerge: true },
          { text: "", hMerge: true },
        ],
        [
          { text: "", vMerge: true },
          { text: "Mid", colSpan: 50 },
          { text: "", hMerge: true },
        ],
        [{ text: "R2C0" }, { text: "R2C1" }, { text: "End", colSpan: 99, rowSpan: 99 }],
      ],
    };
    const { ctx, fills } = makeMockCtx();
    drawPptxTable(ctx, table, "sans-serif");
    const spans: Array<{ text: string; x: number; y: number; w: number; h: number }> = [];
    pushPptxTableSpans(table, (text, x, y, w, h) => {
      spans.push({ text, x, y, w, h });
    });

    const mergedSpan = spans.find((s) => s.text === "Merged");
    const midSpan = spans.find((s) => s.text === "Mid");
    const endSpan = spans.find((s) => s.text === "End");
    expect(fills[0]).toEqual({ x: 10, y: 20, w: 300, h: 60 });
    expect(mergedSpan).toEqual({ text: "Merged", x: 10, y: 20, w: 300, h: 60 });
    expect(fills[1]).toEqual({ x: 110, y: 50, w: 200, h: 30 });
    expect(midSpan).toEqual({ text: "Mid", x: 110, y: 50, w: 200, h: 30 });
    expect(fills[4]).toEqual({ x: 210, y: 80, w: 100, h: 30 });
    expect(endSpan).toEqual({ text: "End", x: 210, y: 80, w: 100, h: 30 });
  });
});

describe("Phase 101-2 #1393: PPTX slide count cap & duplicate reference cleanup", () => {
  it("deduplicates repeated r:id and normalized target paths while preserving order", () => {
    const presXml = `<p:presentation><p:sldIdLst>
      <p:sldId id="256" r:id="rId1"/>
      <p:sldId id="257" r:id="rId2"/>
      <p:sldId id="258" r:id="rId1"/>
      <p:sldId id="259" r:id="rId2Dup"/>
      <p:sldId id="260" r:id="rId3"/>
    </p:sldIdLst></p:presentation>`;
    const rels = new Map([
      ["rId1", "ppt/slides/slide1.xml"],
      ["rId2", "ppt/slides/slide2.xml"],
      ["rId2Dup", "/ppt/./slides/Slide2.XML"],
      ["rId3", "ppt/slides/slide3.xml"],
    ]);
    const duplicates: Array<{ target: string; rId: string | null }> = [];
    const paths = collectSlidePaths(presXml, rels, [], {
      onDuplicate: (target, rId) => duplicates.push({ target, rId }),
    });
    expect(paths).toEqual([
      "ppt/slides/slide1.xml",
      "ppt/slides/slide2.xml",
      "ppt/slides/slide3.xml",
    ]);
    expect(duplicates).toHaveLength(2);
    expect(duplicates[0]?.rId).toBe("rId1");
    expect(duplicates[1]?.rId).toBe("rId2Dup");
  });

  it("throws VellumError when slide count exceeds PPTX_MAX_SLIDES (sldIdLst and fallback)", () => {
    const count = PPTX_MAX_SLIDES + 1;
    const sldIds = Array.from(
      { length: count },
      (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`,
    ).join("");
    const presXml = `<p:presentation><p:sldIdLst>${sldIds}</p:sldIdLst></p:presentation>`;
    const rels = new Map(
      Array.from({ length: count }, (_, i) => [`rId${i + 1}`, `ppt/slides/slide${i + 1}.xml`]),
    );
    try {
      collectSlidePaths(presXml, rels, []);
      expect.unreachable("Expected PPTX slide cap VellumError");
    } catch (err) {
      expect(err).toBeInstanceOf(VellumError);
      expect((err as VellumError).code).toBe("DOCUMENT_OPEN_FAILED");
    }

    expect(() => collectSlidePaths("", new Map(), makeZipEntries(count))).toThrow(VellumError);
  });

  it("records duplicate-reference warning in parsePptxArchive and guards summarizePptxSpeakerNotes", async () => {
    const zip = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: enc.encode(`<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>
          <p:sldId id="256" r:id="rId1"/>
          <p:sldId id="257" r:id="rId1"/>
          <p:sldId id="258" r:id="rId2"/>
        </p:sldIdLst></p:presentation>`),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: enc.encode(`<Relationships>
          <Relationship Id="rId1" Target="slides/slide1.xml"/>
          <Relationship Id="rId2" Target="slides/slide2.xml"/>
        </Relationships>`),
      },
      { name: "ppt/slides/slide1.xml", data: enc.encode(makeSlideXml("First")) },
      { name: "ppt/slides/slide2.xml", data: enc.encode(makeSlideXml("Second")) },
    ]);
    const parsed = await parsePptxArchive(zip, "dedup.pptx");
    expect(parsed.slides.map((s) => s.title)).toEqual(["First", "Second"]);
    expect(parsed.warnings).toContain("Skipped 1 duplicate slide reference(s).");

    const hugeCount = PPTX_MAX_SLIDES + 1;
    const hugeZip = buildStoredZip([
      {
        name: "ppt/presentation.xml",
        data: enc.encode(
          `<p:presentation><p:sldSz cx="9144000" cy="5143500"/><p:sldIdLst>${Array.from(
            { length: hugeCount },
            (_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`,
          ).join("")}</p:sldIdLst></p:presentation>`,
        ),
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        data: enc.encode(
          `<Relationships>${Array.from(
            { length: hugeCount },
            (_, i) => `<Relationship Id="rId${i + 1}" Target="slides/slide${i + 1}.xml"/>`,
          ).join("")}</Relationships>`,
        ),
      },
    ]);
    await expect(parsePptxArchive(hugeZip, "too-many.pptx")).rejects.toMatchObject({
      code: "DOCUMENT_OPEN_FAILED",
    });
    const summary = await summarizePptxSpeakerNotes(hugeZip);
    expect(summary.status).toBe("unverified");
  });
});

describe("Phase 101-2 #1394: PPTX & DOCX numbering startAt and text length caps", () => {
  it("clamps PPTX startAt to OOXML ST_TextBulletStartAtNum bounds [1, 32767]", () => {
    expect(clampPptxStartAt(-100)).toBe(PPTX_MIN_START_AT);
    expect(clampPptxStartAt(0)).toBe(PPTX_MIN_START_AT);
    expect(clampPptxStartAt(Number.NaN)).toBe(PPTX_MIN_START_AT);
    expect(clampPptxStartAt(Number.POSITIVE_INFINITY)).toBe(PPTX_MIN_START_AT);
    expect(clampPptxStartAt(5)).toBe(5);
    expect(clampPptxStartAt(32_767)).toBe(PPTX_MAX_START_AT);
    expect(clampPptxStartAt(999_999_999)).toBe(PPTX_MAX_START_AT);
  });

  it("preserves normal Roman numerals and falls back to arabic digits for out-of-range values", () => {
    expect(formatPptxAutoNumber(1, "romanUcPeriod")).toBe("I.");
    expect(formatPptxAutoNumber(4, "romanLcParenR")).toBe("iv)");
    expect(formatPptxAutoNumber(1999, "romanUcPlain")).toBe("MCMXCIX");
    expect(formatPptxAutoNumber(PPTX_MAX_ROMAN_NUM, "romanUcPlain")).toBe("MMMCMXCIX");
    expect(formatPptxAutoNumber(4000, "romanUcPeriod")).toBe("4000.");
    expect(formatPptxAutoNumber(32_767, "romanLcPeriod")).toBe("32767.");
    expect(formatPptxAutoNumber(1_000_000, "romanUcPeriod")).toBe("1000000.");
    expect(formatPptxAutoNumber(0, "romanUcPeriod")).toBe("0.");
    expect(formatPptxAutoNumber(-3, "romanLcPeriod")).toBe("-3.");
    expect(formatPptxAutoNumber(3, "arabicPeriod")).toBe("3.");
  });

  it("clamps startAt inside parsePptxParagraph for huge and invalid attributes", () => {
    const parseAuto = (type: string, startAt: string) =>
      parsePptxParagraph(
        `<a:p><a:pPr lvl="0"><a:buAutoNum type="${type}" startAt="${startAt}"/></a:pPr><a:r><a:t>Item</a:t></a:r></a:p>`,
        TEST_THEME,
        1,
        new Map(),
      )?.listMarker;
    expect(parseAuto("arabicPeriod", "99999999")).toBe("32767.");
    expect(parseAuto("romanUcPeriod", "99999999")).toBe("32767.");
    expect(parseAuto("arabicPeriod", "-42")).toBe("1.");
    expect(parseAuto("romanUcPeriod", "14")).toBe("XIV.");
  });

  it("caps DOCX numbering lvlText and expanded marker length without breaking normal numbering", () => {
    expect(clampNumberingText("ab😀cd", 3)).toBe("ab😀");

    const hugeLiteral = "X".repeat(500);
    const repeatPlaceholder = "%1".repeat(40);
    const numberingXml = `<w:numbering>
      <w:abstractNum w:abstractNumId="1">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${hugeLiteral}"/></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="2">
        <w:lvl w:ilvl="0"><w:start w:val="3888"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="${repeatPlaceholder}"/></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="3">
        <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1."/></w:lvl>
        <w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2."/></w:lvl>
      </w:abstractNum>
      <w:abstractNum w:abstractNumId="4">
        <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="${"•".repeat(200)}"/></w:lvl>
      </w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num>
      <w:num w:numId="3"><w:abstractNumId w:val="3"/></w:num>
      <w:num w:numId="4"><w:abstractNumId w:val="4"/></w:num>
    </w:numbering>`;
    const numbering = parseNumbering(numberingXml);
    expect(numbering.get("1:0")?.lvlText.length).toBe(DOCX_MAX_LVL_TEXT_LENGTH);

    const state = createDocxNumberingState();
    const warnings: string[] = [];
    const literalMarker = resolveDocxListMarker(
      '<w:numPr><w:numId w:val="1"/><w:ilvl w:val="0"/></w:numPr>',
      undefined,
      numbering,
      state,
      warnings,
    );
    expect(literalMarker?.length).toBe(DOCX_MAX_LVL_TEXT_LENGTH);
    expect(warnings.some((w) => w.includes("truncated"))).toBe(true);

    // 32 repeats of "%1" (capped from 40) * "MMMDCCCLXXXVIII" (15 chars) = 480 -> capped to 128!
    const expandedMarker = resolveDocxListMarker(
      '<w:numPr><w:numId w:val="2"/><w:ilvl w:val="0"/></w:numPr>',
      undefined,
      numbering,
      state,
      warnings,
    );
    expect(expandedMarker?.length).toBe(DOCX_MAX_LIST_MARKER_LENGTH);

    const bulletMarker = resolveDocxListMarker(
      '<w:numPr><w:numId w:val="4"/><w:ilvl w:val="0"/></w:numPr>',
      undefined,
      numbering,
      state,
      warnings,
    );
    expect(bulletMarker?.length).toBe(DOCX_MAX_LVL_TEXT_LENGTH);

    // Normal Roman and multi-level decimal numbering remain exact.
    expect(
      resolveDocxListMarker(
        '<w:numPr><w:numId w:val="3"/><w:ilvl w:val="0"/></w:numPr>',
        undefined,
        numbering,
        state,
      ),
    ).toBe("I.");
    expect(
      resolveDocxListMarker(
        '<w:numPr><w:numId w:val="3"/><w:ilvl w:val="1"/></w:numPr>',
        undefined,
        numbering,
        state,
      ),
    ).toBe("I.1.");

    expect(formatNumValue(42, "upperRoman")).toBe("XLII");
    expect(formatNumValue(4000, "upperRoman")).toBe("4000");
    expect(formatNumValue(1_000_001, "upperLetter")).toBe("1000001");
  });
});
