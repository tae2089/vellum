import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { layoutDocxDocument } from "../src/adapters/docx/docx-layout.js";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import { drawChartCmdsPdf } from "../src/adapters/docx/docx-pdf-draw.js";
import { exportDocxLayoutToPdf } from "../src/adapters/docx/docx-pdf-export.js";
import { parseTrueTypeMetrics } from "../src/adapters/docx/docx-pdf-font.js";
import {
  measurePdfAsciiWidth,
  pdfEscapeAscii,
  sanitizePdfText,
} from "../src/adapters/docx/docx-pdf-text.js";
import { buildStoredZip } from "../src/adapters/docx/docx-serializer.js";
import {
  computeBarGroupGeometry,
  computeChartPlotRect,
  computeLineSegments,
  computePieGeometry,
  resolveChartCartesianPlan,
  resolveUnsupportedChartLabel,
} from "../src/adapters/office-chart-geometry.js";
import { resolveLegendItems, shouldShowLegend } from "../src/adapters/office-chart-legend.js";
import type { OoxmlChart } from "../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../src/adapters/office-chart-render.js";

const enc = new TextEncoder();

function buildZip(entries: Record<string, string>): Uint8Array {
  return buildStoredZip(
    Object.entries(entries).map(([name, body]) => ({ name, data: enc.encode(body) })),
  );
}

function decodeLatin1(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes);
}

function buildChartDocx(chartXml: string): Uint8Array {
  return buildZip({
    "word/document.xml": `<w:document><w:body>
      <w:p><w:r><w:drawing><wp:inline><wp:extent cx="3657600" cy="2286000"/><a:graphic><a:graphicData><c:chart r:id="rCh1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
    </w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships>
      <Relationship Id="rCh1" Target="charts/chart1.xml"/>
    </Relationships>`,
    "word/charts/chart1.xml": chartXml,
  });
}

function makeChartXml(
  tag: string,
  title: string,
  values: number[],
  cats = ["A", "B", "C"],
): string {
  const catPts = cats.map((c, i) => `<c:pt idx="${i}"><c:v>${c}</c:v></c:pt>`).join("");
  const valPts = values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("");
  return `<c:chartSpace><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${title}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:${tag}><c:ser><c:tx><c:v>Series1</c:v></c:tx><c:cat><c:strLit>${catPts}</c:strLit></c:cat><c:val><c:numLit>${valPts}</c:numLit></c:val></c:ser></c:${tag}></c:plotArea></c:chart></c:chartSpace>`;
}

/** Builds a minimal valid TrueType (`sfnt`) font containing all supplied Unicode code points. */
function buildSyntheticTtf(codePoints: number[], advanceUnits = 1000): Uint8Array {
  const sorted = [...new Set(codePoints)].sort((a, b) => a - b);
  const numGlyphs = sorted.length + 1;
  const unitsPerEm = 1000;
  const makeTable = (size: number) => new Uint8Array(size);

  const head = makeTable(54);
  const hdv = new DataView(head.buffer);
  hdv.setUint16(18, unitsPerEm, false);
  hdv.setInt16(36, 0, false);
  hdv.setInt16(38, -200, false);
  hdv.setInt16(40, advanceUnits, false);
  hdv.setInt16(42, 800, false);

  const hhea = makeTable(36);
  const hhv = new DataView(hhea.buffer);
  hhv.setInt16(4, 800, false);
  hhv.setInt16(6, -200, false);
  hhv.setUint16(34, numGlyphs, false);

  const maxp = makeTable(6);
  new DataView(maxp.buffer).setUint16(4, numGlyphs, false);

  const hmtx = makeTable(numGlyphs * 4);
  const hmv = new DataView(hmtx.buffer);
  for (let i = 0; i < numGlyphs; i++) hmv.setUint16(i * 4, advanceUnits, false);

  // Format 12 cmap: supports BMP and SMP cleanly without contiguous range tricks.
  const nGroups = sorted.length;
  const fmt12Len = 16 + nGroups * 12;
  const cmap = makeTable(4 + 8 + fmt12Len);
  const cv = new DataView(cmap.buffer);
  cv.setUint16(0, 0, false);
  cv.setUint16(2, 1, false);
  cv.setUint16(4, 3, false); // platform Windows
  cv.setUint16(6, 10, false); // encoding UCS-4
  cv.setUint32(8, 12, false);
  cv.setUint16(12, 12, false); // format 12
  cv.setUint32(16, fmt12Len, false);
  cv.setUint32(24, nGroups, false);
  for (let i = 0; i < nGroups; i++) {
    const cp = sorted[i] ?? 0;
    const off = 28 + i * 12;
    cv.setUint32(off, cp, false);
    cv.setUint32(off + 4, cp, false);
    cv.setUint32(off + 8, i + 1, false);
  }

  const tables: Array<[string, Uint8Array]> = [
    ["cmap", cmap],
    ["head", head],
    ["hhea", hhea],
    ["hmtx", hmtx],
    ["maxp", maxp],
  ];
  let offset = 12 + tables.length * 16;
  const entries = tables.map(([tag, data]) => {
    const rec = { tag, data, offset };
    offset += data.byteLength;
    return rec;
  });
  const out = new Uint8Array(offset);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, 0x00010000, false);
  ov.setUint16(4, entries.length, false);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    const recOff = 12 + i * 16;
    for (let j = 0; j < 4; j++) out[recOff + j] = e.tag.charCodeAt(j);
    ov.setUint32(recOff + 8, e.offset, false);
    ov.setUint32(recOff + 12, e.data.byteLength, false);
    out.set(e.data, e.offset);
  }
  return out;
}

function createMockCanvasCtx() {
  const fillRects: Array<[number, number, number, number]> = [];
  const arcs: Array<[number, number, number, number, number]> = [];
  const lines: Array<[number, number]> = [];
  const texts: string[] = [];
  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    fill() {},
    stroke() {},
    moveTo(x: number, y: number) {
      lines.push([x, y]);
    },
    lineTo(x: number, y: number) {
      lines.push([x, y]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fillRects.push([x, y, w, h]);
    },
    strokeRect() {},
    arc(x: number, y: number, r: number, start: number, end: number) {
      arcs.push([x, y, r, start, end]);
    },
    fillText(text: string) {
      texts.push(text);
    },
    measureText(text: string) {
      return { width: text.length * 5 };
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, fillRects, arcs, lines, texts };
}

function parseTmRuns(
  pdfText: string,
): Array<{ font: string; size: number; x: number; y: number; raw: string }> {
  const out: Array<{ font: string; size: number; x: number; y: number; raw: string }> = [];
  const re =
    /BT (\/F\S+) ([\d.]+) Tf [^\n]*? 1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm (\([^)]*\)|<[0-9A-Fa-f]*>) Tj/g;
  for (const m of pdfText.matchAll(re)) {
    out.push({
      font: m[1] ?? "",
      size: Number.parseFloat(m[2] ?? "0"),
      x: Number.parseFloat(m[3] ?? "0"),
      y: Number.parseFloat(m[4] ?? "0"),
      raw: m[5] ?? "",
    });
  }
  return out;
}

describe("Phase 100-2 #1214: DOCX→PDF charts share geometry, render pie & negative bars, warn on unsupported", () => {
  it("renders negative bar (50, -30, 20) below zero baseline matching viewer geometry", () => {
    const chart: OoxmlChart = {
      type: "bar",
      title: "DeltaChart",
      series: [{ name: "S1", categories: ["A", "B", "C"], values: [50, -30, 20] }],
    };
    const bounds = { x: 40, y: 60, width: 320, height: 180 };
    const pageH = 800;
    const mock = createMockCanvasCtx();
    renderOoxmlChartToCanvas(mock.ctx, chart, bounds);

    const legendItems = resolveLegendItems(chart);
    const plot = computeChartPlotRect(chart, bounds, shouldShowLegend(chart, legendItems), false);
    const plan = resolveChartCartesianPlan(chart);
    const geom = computeBarGroupGeometry(
      plan.primaryBars,
      plan.primaryRange,
      plot,
      false,
      false,
      false,
    );
    expect(geom.bars).toHaveLength(3);
    expect(geom.bars[1]?.isPos).toBe(false);

    const cmds: string[] = [];
    drawChartCmdsPdf(
      cmds,
      { chart, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      pageH,
      (raw) => ({
        font: "/F1",
        literal: `(${raw})`,
      }),
    );
    const joined = cmds.join("\n");
    const pdfZeroY = pageH - geom.basePos;
    expect(joined).toContain(`${plot.x.toFixed(2)} ${pdfZeroY.toFixed(2)} m`);

    // Every computed viewer bar rect appears verbatim in PDF bottom-up coords.
    for (const bar of geom.bars) {
      const pdfY = pageH - (bar.y + bar.h);
      expect(joined).toContain(
        `${bar.x.toFixed(2)} ${pdfY.toFixed(2)} ${bar.w.toFixed(2)} ${bar.h.toFixed(2)} re f`,
      );
      const viewerMatch = mock.fillRects.some(
        ([x, y, w, h]) =>
          Math.abs(x - bar.x) < 0.05 &&
          Math.abs(y - bar.y) < 0.05 &&
          Math.abs(w - bar.w) < 0.05 &&
          Math.abs(h - bar.h) < 0.05,
      );
      expect(viewerMatch).toBe(true);
    }
    // Negative bar (-30) lies strictly below the zero baseline in PDF coords.
    const negBar = geom.bars[1];
    expect(negBar ? pageH - (negBar.y + negBar.h) : Infinity).toBeLessThan(pdfZeroY);
  });

  it("renders line chart points matching viewer coordinates including negative values", () => {
    const chart: OoxmlChart = {
      type: "line",
      title: "Trend",
      series: [{ name: "L1", categories: ["A", "B", "C"], values: [50, -30, 20] }],
    };
    const bounds = { x: 40, y: 80, width: 300, height: 160 };
    const pageH = 800;
    const legendItems = resolveLegendItems(chart);
    const plot = computeChartPlotRect(chart, bounds, shouldShowLegend(chart, legendItems), false);
    const plan = resolveChartCartesianPlan(chart);
    const lineSeries = plan.primaryLines[0];
    if (!lineSeries) throw new Error("Expected primary line series");
    const segs = computeLineSegments(lineSeries, plan.primaryRange, plot, 3);
    const cmds: string[] = [];
    drawChartCmdsPdf(
      cmds,
      { chart, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      pageH,
      (raw) => ({
        font: "/F1",
        literal: `(${raw})`,
      }),
    );
    const joined = cmds.join("\n");
    for (const pt of segs[0] ?? []) {
      expect(joined).toContain(`${pt.x.toFixed(2)} ${(pageH - pt.y).toFixed(2)}`);
    }
    // Negative point (-30) has lower PDF y than positive point (50).
    const pts = segs[0] ?? [];
    expect(pageH - (pts[1]?.y ?? 0)).toBeLessThan(pageH - (pts[0]?.y ?? 0));
  });

  it("renders pie charts as vector wedges (not bars) matching viewer slice angles", async () => {
    const parsed = await parseDocxArchive(
      buildChartDocx(makeChartXml("pieChart", "Share", [50, 30, 20])),
      "pie.docx",
    );
    const layout = layoutDocxDocument(parsed);
    const ch = layout.pages[0]?.charts?.[0];
    const page0 = layout.pages[0];
    if (!ch || !page0) throw new Error("Expected pie chart on page 0");
    expect(ch.chart.type).toBe("pie");
    const mock = createMockCanvasCtx();
    renderOoxmlChartToCanvas(mock.ctx, ch.chart, {
      x: ch.x,
      y: ch.y,
      width: ch.width,
      height: ch.height,
    });
    expect(mock.arcs).toHaveLength(3);

    const pdf = decodeLatin1(await exportDocxLayoutToPdf(layout.pages, parsed));
    // Pie emits cubic Bezier curves (` c `) closed with `h f`, NOT rectangular bars inside plot.
    expect(pdf).toContain(" c ");
    expect(pdf).toContain("h f");
    expect(pdf).toContain("Share");
    const hasLegend = shouldShowLegend(ch.chart, resolveLegendItems(ch.chart));
    const plot = computeChartPlotRect(
      ch.chart,
      { x: ch.x, y: ch.y, width: ch.width, height: ch.height },
      hasLegend,
      false,
    );
    const pieGeom = computePieGeometry(ch.chart, plot);
    if (!pieGeom) throw new Error("Expected pie geometry");
    expect(pieGeom.slices).toHaveLength(3);
    expect(pdf).toContain(`${pieGeom.cx.toFixed(2)} ${(page0.height - pieGeom.cy).toFixed(2)} m`);
  });

  it("draws Unsupported chart notice and records warning for doughnut, radar, and scatter charts", async () => {
    for (const tag of ["doughnutChart", "radarChart", "scatterChart"]) {
      const parsed = await parseDocxArchive(
        buildChartDocx(makeChartXml(tag, `Title_${tag}`, [50, -30, 20])),
        `${tag}.docx`,
      );
      const layout = layoutDocxDocument(parsed);
      const ch = layout.pages[0]?.charts?.[0];
      if (!ch) throw new Error(`Expected unsupported chart for ${tag}`);
      expect(ch.chart.type).toBe("unsupported");
      const expectedNotice = resolveUnsupportedChartLabel(ch.chart);

      const mock = createMockCanvasCtx();
      renderOoxmlChartToCanvas(mock.ctx, ch.chart, {
        x: ch.x,
        y: ch.y,
        width: ch.width,
        height: ch.height,
      });
      expect(mock.texts).toContain(expectedNotice);

      const pdf = decodeLatin1(await exportDocxLayoutToPdf(layout.pages, parsed));
      expect(pdf).toContain(`(${pdfEscapeAscii(expectedNotice)})`);
      expect(parsed.warnings?.some((w) => w.includes("Unsupported chart") && w.includes(tag))).toBe(
        true,
      );
    }
  });
});

describe("Phase 100-2 #1254: Opt-in flattenExternalLinks option for DOCX→PDF export", () => {
  it("omits /URI link annotations while preserving Korean text, multi-line wrapping, layout, and literal URL text", async () => {
    const literalUrl = "https://example.test/literal-in-text";
    const zip = buildZip({
      "word/document.xml": `<w:document><w:body>
        <w:p>
          <w:r><w:t>검토용 한글 문서 안내: </w:t></w:r>
          <w:hyperlink r:id="rL1"><w:r><w:t>아주 긴 한글 외부 링크 표시 문구로서 여러 줄로 자동 줄바꿈되어야 하는 테스트 항목 ${literalUrl}</w:t></w:r></w:hyperlink>
        </w:p>
      </w:body></w:document>`,
      "word/_rels/document.xml.rels": `<Relationships>
        <Relationship Id="rL1" Target="https://example.test/external-target" TargetMode="External"/>
      </Relationships>`,
    });
    const origCopy = new Uint8Array(zip);
    const parsedDefault = await parseDocxArchive(zip, "links.docx");
    const layoutDefault = layoutDocxDocument(parsedDefault);
    expect(layoutDefault.pages[0]?.links.length).toBeGreaterThanOrEqual(2);

    // Default export keeps /URI link annotations unchanged.
    const defaultPdf = decodeLatin1(
      await exportDocxLayoutToPdf(layoutDefault.pages, parsedDefault),
    );
    expect(defaultPdf).toContain("/Subtype /Link");
    expect(defaultPdf).toContain("/S /URI");
    expect(defaultPdf).toContain("https://example.test/external-target");

    // Opt-in flattened export removes external link annotations while preserving layout & text.
    const parsedFlat = await parseDocxArchive(zip, "links.docx");
    const layoutFlat = layoutDocxDocument(parsedFlat);
    const flatPdf = decodeLatin1(
      await exportDocxLayoutToPdf(layoutFlat.pages, parsedFlat, { flattenExternalLinks: true }),
    );
    expect(flatPdf).not.toContain("/Subtype /Link");
    expect(flatPdf).not.toContain("/S /URI");
    expect(flatPdf).not.toContain("https://example.test/external-target");
    expect(flatPdf).not.toContain("/Annots [");
    // Literal URL inside display text itself remains visible.
    expect(flatPdf).toContain(literalUrl);
    // Page count & text line Y coordinates are identical between default and flattened exports.
    expect(layoutFlat.pages.length).toBe(layoutDefault.pages.length);
    const defaultTms = parseTmRuns(defaultPdf);
    const flatTms = parseTmRuns(flatPdf);
    expect(flatTms.map((t) => [t.x, t.y, t.raw])).toEqual(defaultTms.map((t) => [t.x, t.y, t.raw]));
    // Source DOCX bytes are never mutated.
    expect(Array.from(zip)).toEqual(Array.from(origCopy));
  });
});

describe("Phase 100-2 #1462: Multilingual embedded glyphs & warning before '?' substitution", () => {
  const ja = "こんにちは";
  const ru = "Привет";
  const cs = "čeština";
  const sampleText = `${ja} ${ru} ${cs}`;

  it("warns strictly BEFORE substituting '?' when no supporting font is embedded", async () => {
    const events: string[] = [];
    const sanitized = sanitizePdfText(sampleText, undefined, null, {
      onBeforeSubstitute: (ch) => events.push(`warn:${ch}`),
    });
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]).toBe("warn:こ");
    expect(sanitized).toBe("????? ?????? ?e?tina");

    const parsed = await parseDocxArchive(
      buildZip({
        "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>${sampleText}</w:t></w:r></w:p></w:body></w:document>`,
      }),
      "multi.docx",
    );
    const pdf = decodeLatin1(await exportDocxLayoutToPdf(layoutDocxDocument(parsed).pages, parsed));
    expect(pdf).toContain("?????");
    expect(pdf).toContain("??????");
    expect(parsed.warnings?.some((w) => w.includes("will be substituted with '?'"))).toBe(true);
    expect(parsed.warnings?.some((w) => w.includes("unrenderable"))).toBe(true);
  });

  it("stores ALL supported Japanese, Russian, Czech, and Korean glyphs from embedded TTF", async () => {
    const allChars = [..." ?한글", ...ja, ...ru, ...cs];
    const codePoints = allChars.map((ch) => ch.codePointAt(0) ?? 0x3f);
    const ttf = buildSyntheticTtf(codePoints, 900);
    expect(parseTrueTypeMetrics(ttf)?.cmap.has(0x010d)).toBe(true); // č
    expect(parseTrueTypeMetrics(ttf)?.cmap.has(0x041f)).toBe(true); // П
    expect(parseTrueTypeMetrics(ttf)?.cmap.has(0x3053)).toBe(true); // こ

    const parsed = await parseDocxArchive(
      buildZip({
        "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>${sampleText} 한글</w:t></w:r></w:p></w:body></w:document>`,
      }),
      "multi-ttf.docx",
    );
    const pdf = decodeLatin1(
      await exportDocxLayoutToPdf(layoutDocxDocument(parsed).pages, parsed, { fontBytes: ttf }),
    );
    expect(pdf).toContain("/ToUnicode");
    for (const ch of [...ja, ...ru, "č", "š", "한", "글"]) {
      const hex = (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
      expect(pdf).toContain(`<${hex}>`);
    }
    expect(parsed.warnings?.some((w) => w.includes("unrenderable")) ?? false).toBe(false);
    expect(parsed.warnings?.some((w) => w.includes("substituted with '?'")) ?? false).toBe(false);
  });

  it("preserves Japanese glyphs and warns before substituting unsupported Russian/Czech glyphs", async () => {
    const ttfJaOnly = buildSyntheticTtf(
      [..." ?".split("").map((c) => c.charCodeAt(0)), ...[...ja].map((c) => c.codePointAt(0) ?? 0)],
      950,
    );
    const parsed = await parseDocxArchive(
      buildZip({
        "word/document.xml": `<w:document><w:body><w:p><w:r><w:t>${sampleText}</w:t></w:r></w:p></w:body></w:document>`,
      }),
      "ja-only.docx",
    );
    const pdf = decodeLatin1(
      await exportDocxLayoutToPdf(layoutDocxDocument(parsed).pages, parsed, {
        fontBytes: ttfJaOnly,
      }),
    );
    for (const ch of ja) {
      const hex = (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0");
      expect(pdf).toContain(`<${hex}>`);
    }
    expect(parsed.warnings?.some((w) => w.includes("will be substituted with '?'"))).toBe(true);
    expect(parsed.warnings?.some((w) => w.includes("П") && w.includes("č"))).toBe(true);
  });
});

describe("Phase 100-2 #1548: Mixed English+Korean spacing in headings, tables, and body", () => {
  it("advances mixed-run x coordinates by exact Helvetica/TTF output width and trailing space", async () => {
    const fixturePath = resolve(
      import.meta.dirname,
      "../../../tests/fixtures/rich-korean-sample.docx",
    );
    const bytes = new Uint8Array(readFileSync(fixturePath));
    const parsed = await parseDocxArchive(bytes, "rich-korean-sample.docx");
    const layout = layoutDocxDocument(parsed);
    const pdf = decodeLatin1(await exportDocxLayoutToPdf(layout.pages, parsed));
    const tms = parseTmRuns(pdf);

    // Sort top-to-bottom (page.cells are emitted before page.lines in PDF content streams).
    const vellumRuns = tms.filter((t) => t.raw === "(Vellum DOCX )").sort((a, b) => b.y - a.y);
    expect(vellumRuns).toHaveLength(2);

    // 1. Heading: "Vellum DOCX 기술 보고서"
    const headingEn = vellumRuns[0];
    if (!headingEn) throw new Error("Expected heading run");
    const headingKo = tms.find((t) => Math.abs(t.y - headingEn.y) < 0.5 && t.x > headingEn.x);
    if (!headingKo) throw new Error("Expected heading Korean run");
    const enNoSpaceW = measurePdfAsciiWidth("Vellum DOCX", true, headingEn.size);
    const spaceW = measurePdfAsciiWidth(" ", true, headingEn.size);
    expect(headingKo.x - (headingEn.x + enNoSpaceW)).toBeCloseTo(spaceW, 1);

    // 2. Table header: "Vellum DOCX 지원 기능 요약표 (병합 헤더)"
    const tableEn = vellumRuns[1];
    if (!tableEn) throw new Error("Expected table header run");
    const tableKo = tms.find((t) => Math.abs(t.y - tableEn.y) < 0.5 && t.x > tableEn.x);
    if (!tableKo) throw new Error("Expected table Korean run");
    const tblNoSpaceW = measurePdfAsciiWidth("Vellum DOCX", true, tableEn.size);
    const tblSpaceW = measurePdfAsciiWidth(" ", true, tableEn.size);
    expect(tableKo.x - (tableEn.x + tblNoSpaceW)).toBeCloseTo(tblSpaceW, 1);

    // 3. Body mixed run with embedded TTF custom advance width (non-ASCII -> ASCII boundary).
    const ttfWide = buildSyntheticTtf(
      [..." ?기술보고서".split("").map((c) => c.codePointAt(0) ?? 0x3f)],
      1150,
    );
    const bodyDoc = await parseDocxArchive(
      buildZip({
        "word/document.xml": `<w:document><w:body><w:p>
          <w:r><w:t>기술 PDF</w:t></w:r>
        </w:p></w:body></w:document>`,
      }),
      "body-mixed.docx",
    );
    const bodyPdf = decodeLatin1(
      await exportDocxLayoutToPdf(layoutDocxDocument(bodyDoc).pages, bodyDoc, {
        fontBytes: ttfWide,
      }),
    );
    const bodyTms = parseTmRuns(bodyPdf);
    const bodyKo = bodyTms.find((t) => t.font === "/F2");
    const bodyEn = bodyTms.find((t) => t.font === "/F1" && t.raw === "( PDF)");
    if (!bodyKo || !bodyEn) throw new Error("Expected body Korean and English runs");
    // 2 glyphs at 1150/1000 em each = 2.3 * fontSize
    expect(bodyEn.x - bodyKo.x).toBeCloseTo(2 * 1.15 * bodyKo.size, 1);

    // 4. Multi-run contiguous boundary in body text: "Vellum DOCX " + "기술 보고서"
    const multiDoc = await parseDocxArchive(
      buildZip({
        "word/document.xml": `<w:document><w:body><w:p>
          <w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Vellum DOCX </w:t></w:r>
          <w:r><w:t>기술 보고서</w:t></w:r>
        </w:p></w:body></w:document>`,
      }),
      "multi-run.docx",
    );
    const multiTms = parseTmRuns(
      decodeLatin1(await exportDocxLayoutToPdf(layoutDocxDocument(multiDoc).pages, multiDoc)),
    );
    const mrEn = multiTms.find((t) => t.raw === "(Vellum DOCX )");
    const mrKo = multiTms.find((t) => mrEn && Math.abs(t.y - mrEn.y) < 0.5 && t.x > mrEn.x);
    if (!mrEn || !mrKo) throw new Error("Expected multi-run English and Korean runs");
    expect(mrKo.x).toBeGreaterThanOrEqual(
      mrEn.x + measurePdfAsciiWidth("Vellum DOCX ", true, mrEn.size) - 0.02,
    );
  });
});
