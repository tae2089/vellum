import { describe, expect, it, vi } from "vitest";
import { parseGraphicTable } from "../src/adapters/pptx/pptx-helpers.js";
import type { PptxRichTableCell } from "../src/adapters/pptx/pptx-table-cell.js";
import {
  drawPptxTable,
  pushPptxTableSpans,
  resolvePptxTablePalette,
} from "../src/adapters/pptx/pptx-table-render.js";
import type { PptxTable } from "../src/adapters/pptx/pptx-types.js";

const TEST_THEME = new Map<string, string>([
  ["dk1", "#000000"],
  ["lt1", "#ffffff"],
  ["accent1", "#2563eb"],
]);

interface RecordedText {
  text: string;
  x: number;
  y: number;
  font: string;
  fillStyle: string;
}

interface RecordedRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fillStyle: string;
}

function makeMockCtx() {
  const texts: RecordedText[] = [];
  const rects: RecordedRect[] = [];
  let fillStyle = "#000000";
  let strokeStyle = "#000000";
  let lineWidth = 1;
  let font = "";
  let textBaseline = "alphabetic";
  let textAlign = "left";
  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    clip: vi.fn(),
    beginPath: vi.fn(),
    rect: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ x, y, w, h, fillStyle });
    },
    fillText: (text: string, x: number, y: number) => {
      texts.push({ text, x, y, font, fillStyle });
    },
    measureText: (text: string) => {
      const m = /(\d+(?:\.\d+)?)px/.exec(font);
      const sz = m ? Number.parseFloat(m[1] ?? "11") : 11;
      return { width: text.length * sz * 0.55 };
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, texts, rects };
}

function wrapTableXml(tcXml: string, tblPrAttrs = 'firstRow="0"'): string {
  return `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
    <a:tblPr ${tblPrAttrs}/>
    <a:tblGrid><a:gridCol w="3810000"/></a:tblGrid>
    <a:tr h="1905000">${tcXml}</a:tr>
  </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

describe("Phase 102-3 #1678: PPTX table cell per-run/paragraph formatting, lists & margins", () => {
  it("preserves bold-red + plain runs, bullet marker, and marL='500000' from the #1678 repro", () => {
    const xml = wrapTableXml(`<a:tc>
      <a:txBody>
        <a:p>
          <a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Red</a:t></a:r>
          <a:r><a:t> plain</a:t></a:r>
        </a:p>
        <a:p>
          <a:pPr><a:buChar char="•"/></a:pPr>
          <a:r><a:t>item</a:t></a:r>
        </a:p>
      </a:txBody>
      <a:tcPr marL="500000"/>
    </a:tc>`);
    const tbl = parseGraphicTable(xml, { x: 10, y: 20, width: 300, height: 150 }, TEST_THEME);
    expect(tbl).not.toBeNull();
    if (!tbl) return;

    const cell = tbl.cells?.[0]?.[0] as PptxRichTableCell;
    const expectedMarL = 500000 / 12700;
    expect(cell.insets?.left).toBeCloseTo(expectedMarL, 4);
    expect(cell.insets?.right).toBe(5);
    expect(cell.insets?.top).toBe(5);
    expect(cell.insets?.bottom).toBe(5);
    expect(cell.paragraphs).toHaveLength(2);
    expect(cell.paragraphs?.[0]?.runs?.[0]).toMatchObject({
      text: "Red",
      bold: true,
      color: "#ff0000",
    });
    expect(cell.paragraphs?.[0]?.runs?.[1]).toMatchObject({
      text: " plain",
      bold: false,
      color: "#0f172a",
    });
    expect(cell.paragraphs?.[1]?.listMarker).toBe("•");
    expect(cell.paragraphs?.[1]?.text).toBe("item");

    const { ctx, texts } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");

    const redRun = texts.find((t) => t.text === "Red");
    const plainRun = texts.find((t) => t.text === " plain");
    const bullet = texts.find((t) => t.text === "•");
    const item = texts.find((t) => t.text === "item");
    expect(redRun?.font).toContain("700");
    expect(redRun?.fillStyle.toLowerCase()).toBe("#ff0000");
    expect(plainRun?.font).toContain("400");
    expect(plainRun?.fillStyle.toLowerCase()).toBe("#0f172a");
    expect(redRun?.x).toBeCloseTo(10 + expectedMarL, 2);
    expect(plainRun?.x ?? 0).toBeGreaterThan(redRun?.x ?? 0);
    expect(bullet?.x).toBeCloseTo(10 + expectedMarL, 2);
    expect(bullet?.font).toContain("400");
    expect(item?.x ?? 0).toBeGreaterThan(bullet?.x ?? 0);
    expect(item?.y ?? 0).toBeGreaterThan(redRun?.y ?? 0);
  });

  it("preserves trailing emphasis (italic, bold, underline, fontSize, color) without dropping it", () => {
    const xml = wrapTableXml(`<a:tc>
      <a:txBody>
        <a:p>
          <a:r><a:t>Intro </a:t></a:r>
          <a:r><a:rPr sz="1600" b="1" i="1" u="sng"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:rPr><a:t>Focus</a:t></a:r>
        </a:p>
      </a:txBody>
    </a:tc>`);
    const tbl = parseGraphicTable(xml, { x: 0, y: 0, width: 300, height: 100 }, TEST_THEME);
    if (!tbl) throw new Error("expected table");
    const { ctx, texts, rects } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");

    const intro = texts.find((t) => t.text === "Intro ");
    const focus = texts.find((t) => t.text === "Focus");
    expect(intro?.font).toContain("400 11px");
    expect(intro?.fillStyle.toLowerCase()).toBe("#0f172a");
    expect(focus?.font).toContain("italic 700 16px");
    expect(focus?.fillStyle.toLowerCase()).toBe("#0000ff");
    // Background rect + underline rect for Focus.
    const underlineRect = rects.find((r) => r.fillStyle.toLowerCase() === "#0000ff");
    expect(underlineRect).toBeDefined();
    expect(underlineRect?.x).toBeCloseTo(focus?.x ?? -1, 2);
  });

  it("applies alignment and font size independently per paragraph", () => {
    const xml = wrapTableXml(`<a:tc>
      <a:txBody>
        <a:p><a:pPr algn="l"/><a:r><a:rPr sz="1800"/><a:t>Left18</a:t></a:r></a:p>
        <a:p><a:pPr algn="r"/><a:r><a:rPr sz="1000"/><a:t>Right10</a:t></a:r></a:p>
        <a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1200"/><a:t>Ctr12</a:t></a:r></a:p>
      </a:txBody>
      <a:tcPr marL="127000" marR="254000" marT="127000"/>
    </a:tc>`);
    const tbl = parseGraphicTable(xml, { x: 0, y: 0, width: 200, height: 120 }, TEST_THEME);
    if (!tbl) throw new Error("expected table");
    const { ctx, texts } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");

    const left = texts.find((t) => t.text === "Left18");
    const right = texts.find((t) => t.text === "Right10");
    const ctr = texts.find((t) => t.text === "Ctr12");
    expect(left?.font).toContain("18px");
    expect(right?.font).toContain("10px");
    expect(ctr?.font).toContain("12px");
    expect(left?.x).toBeCloseTo(10, 1);
    const rightW = "Right10".length * 10 * 0.55;
    expect((right?.x ?? 0) + rightW).toBeCloseTo(200 - 20, 1);
    const ctrW = "Ctr12".length * 12 * 0.55;
    const expectedCtrX = 10 + (170 - ctrW) / 2;
    expect(ctr?.x).toBeCloseTo(expectedCtrX, 1);
  });

  it("renders bullet and auto-numbered lists and resets counters independently per cell", () => {
    const xml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblPr firstRow="0"/>
      <a:tblGrid><a:gridCol w="1905000"/><a:gridCol w="1905000"/></a:tblGrid>
      <a:tr h="1905000">
        <a:tc><a:txBody>
          <a:p><a:pPr><a:buChar char="▪"/></a:pPr><a:r><a:t>Square</a:t></a:r></a:p>
          <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>First</a:t></a:r></a:p>
          <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Second</a:t></a:r></a:p>
          <a:p><a:pPr><a:buNone/></a:pPr><a:r><a:t>Plain</a:t></a:r></a:p>
        </a:txBody></a:tc>
        <a:tc><a:txBody>
          <a:p><a:pPr><a:buAutoNum type="arabicPeriod"/></a:pPr><a:r><a:t>Cell2First</a:t></a:r></a:p>
          <a:p><a:pPr><a:buAutoNum type="alphaLcParenR" startAt="3"/></a:pPr><a:r><a:t>AlphaC</a:t></a:r></a:p>
        </a:txBody></a:tc>
      </a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const tbl = parseGraphicTable(xml, { x: 0, y: 0, width: 300, height: 150 }, TEST_THEME);
    if (!tbl) throw new Error("expected table");
    const { ctx, texts } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");

    expect(texts.filter((t) => t.text === "▪")).toHaveLength(1);
    // Both cells start numbering at 1. independently!
    expect(texts.filter((t) => t.text === "1.")).toHaveLength(2);
    expect(texts.filter((t) => t.text === "2.")).toHaveLength(1);
    expect(texts.filter((t) => t.text === "c)")).toHaveLength(1);
    const plain = texts.find((t) => t.text === "Plain");
    expect(plain?.x).toBeCloseTo(5, 1);
  });

  it("parses marL/marR/marT/marB including explicit 0, ignores invalid values, and defaults omitted to 5pt", () => {
    const xml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblPr firstRow="0"/>
      <a:tblGrid><a:gridCol w="1270000"/><a:gridCol w="1270000"/><a:gridCol w="1270000"/></a:tblGrid>
      <a:tr h="1270000">
        <a:tc><a:txBody><a:p><a:r><a:t>AllFour</a:t></a:r></a:p></a:txBody><a:tcPr marL="254000" marR="381000" marT="127000" marB="190500"/></a:tc>
        <a:tc><a:txBody><a:p><a:r><a:t>Zero</a:t></a:r></a:p></a:txBody><a:tcPr marL="0" marT="0"/></a:tc>
        <a:tc><a:txBody><a:p><a:r><a:t>Default</a:t></a:r></a:p></a:txBody><a:tcPr marL="bad"/></a:tc>
      </a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const tbl = parseGraphicTable(xml, { x: 0, y: 0, width: 300, height: 100 }, TEST_THEME);
    if (!tbl) throw new Error("expected table");
    const c0 = tbl.cells?.[0]?.[0] as PptxRichTableCell;
    const c1 = tbl.cells?.[0]?.[1] as PptxRichTableCell;
    const c2 = tbl.cells?.[0]?.[2] as PptxRichTableCell;
    expect(c0.insets).toEqual({ left: 20, right: 30, top: 10, bottom: 15 });
    expect(c1.insets).toEqual({ left: 0, right: 5, top: 0, bottom: 5 });
    expect(c2.insets).toBeUndefined();

    const { ctx, texts } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");
    expect(texts.find((t) => t.text === "AllFour")?.x).toBeCloseTo(20, 1);
    expect(texts.find((t) => t.text === "Zero")?.x).toBeCloseTo(100, 1);
    expect(texts.find((t) => t.text === "Default")?.x).toBeCloseTo(205, 1);
  });

  it("applies header defaults only to unstyled runs while honoring explicit b='0' and colors", () => {
    const styleGuid = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";
    const xml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblPr firstRow="1"><a:tableStyleId>${styleGuid}</a:tableStyleId></a:tblPr>
      <a:tblGrid><a:gridCol w="3810000"/></a:tblGrid>
      <a:tr h="762000"><a:tc><a:txBody><a:p>
        <a:r><a:t>Title </a:t></a:r>
        <a:r><a:rPr b="0"><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></a:rPr><a:t>sub</a:t></a:r>
      </a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const tbl = parseGraphicTable(xml, { x: 0, y: 0, width: 300, height: 60 }, TEST_THEME);
    if (!tbl) throw new Error("expected table");
    const palette = resolvePptxTablePalette(styleGuid);
    const { ctx, texts } = makeMockCtx();
    drawPptxTable(ctx, tbl, "sans-serif");
    const title = texts.find((t) => t.text === "Title ");
    const sub = texts.find((t) => t.text === "sub");
    expect(title?.font).toContain("700");
    expect(title?.fillStyle.toLowerCase()).toBe(palette.headerText.toLowerCase());
    expect(sub?.font).toContain("400");
    expect(sub?.fillStyle.toLowerCase()).toBe("#ffff00");
  });

  it("aligns pushPptxTableSpans with rendered layout margins while keeping #1389 clamped spans", () => {
    const xml = `<p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tblPr firstRow="0"/>
      <a:tblGrid><a:gridCol w="1905000"/><a:gridCol w="1905000"/></a:tblGrid>
      <a:tr h="1270000">
        <a:tc gridSpan="99"><a:txBody>
          <a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Red</a:t></a:r><a:r><a:t> plain</a:t></a:r></a:p>
          <a:p><a:pPr><a:buChar char="•"/></a:pPr><a:r><a:t>item</a:t></a:r></a:p>
        </a:txBody><a:tcPr marL="500000" marT="127000"/></a:tc>
        <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
      </a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
    const tbl = parseGraphicTable(xml, { x: 20, y: 30, width: 300, height: 100 }, TEST_THEME);
    if (!tbl) throw new Error("expected table");
    expect(tbl.cells?.[0]?.[0]?.colSpan).toBe(2);

    const spans: Array<{ text: string; x: number; y: number; w: number; h: number }> = [];
    pushPptxTableSpans(tbl, (text, x, y, w, h) => spans.push({ text, x, y, w, h }));
    const marL = 500000 / 12700;
    const p1 = spans.find((s) => s.text === "Red plain");
    const p2 = spans.find((s) => s.text === "item");
    expect(p1?.x).toBeCloseTo(20 + marL, 1);
    expect(p1?.y).toBeCloseTo(30 + 10, 1);
    expect(p2?.x ?? 0).toBeGreaterThan(20 + marL);
    expect(p2?.y ?? 0).toBeGreaterThan(p1?.y ?? 0);

    // Plain manual cell preserves clamped rect span (#1389).
    const plainTbl: PptxTable = {
      x: 10,
      y: 20,
      width: 200,
      height: 60,
      colWidths: [100, 100],
      rowHeights: [60],
      rows: [["Wide", ""]],
      cells: [
        [
          { text: "Wide", colSpan: 99 },
          { text: "", hMerge: true },
        ],
      ],
    };
    const plainSpans: Array<{ text: string; x: number; y: number; w: number; h: number }> = [];
    pushPptxTableSpans(plainTbl, (text, x, y, w, h) => plainSpans.push({ text, x, y, w, h }));
    expect(plainSpans).toEqual([{ text: "Wide", x: 10, y: 20, w: 200, h: 60 }]);
  });
});
