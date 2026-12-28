import { describe, expect, it, vi } from "vitest";
import { parseDocxArchive } from "../src/adapters/docx/docx-parser.js";
import {
  OOXML_CHART_MAX_POINT_INDEX,
  OOXML_CHART_MAX_POINTS,
  OOXML_CHART_MAX_SERIES,
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../src/adapters/office-charts-omml.js";
import { parsePptxArchive } from "../src/adapters/pptx/pptx-parser.js";
import { parseXlsxArchive } from "../src/adapters/xlsx/xlsx-parser.js";

const enc = new TextEncoder();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c ^= data[i] ?? 0;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Record<string, string | Uint8Array>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  const list = Object.entries(entries);
  for (const [name, content] of list) {
    const nameBytes = enc.encode(name);
    const data = typeof content === "string" ? enc.encode(content) : content;
    const crc = crc32(data);
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);
    locals.push(lfh, data);
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    centrals.push(cdh);
    offset += lfh.length + data.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, list.length, true);
  ev.setUint16(10, list.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let pos = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

interface RecordedRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fillStyle: string;
}

interface RecordedText {
  text: string;
  x: number;
  y: number;
  align: string;
}

interface RecordedPoint {
  x: number;
  y: number;
}

function createRecordingCtx() {
  const rects: RecordedRect[] = [];
  const texts: RecordedText[] = [];
  const lines: RecordedPoint[][] = [];
  let currentPath: RecordedPoint[] = [];

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    save: vi.fn(),
    restore: vi.fn(),
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, fillStyle: this.fillStyle });
    },
    strokeRect: vi.fn(),
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, align: this.textAlign });
    },
    beginPath() {
      currentPath = [];
    },
    moveTo(x: number, y: number) {
      currentPath.push({ x, y });
    },
    lineTo(x: number, y: number) {
      currentPath.push({ x, y });
    },
    arc: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke() {
      lines.push(currentPath);
      currentPath = [];
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, rects, texts, lines };
}

const VALID_BAR_CHART_XML = `<c:chartSpace><c:chart>
  <c:title><c:tx><c:rich><a:p><a:r><a:t>Valid Sales</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
    <c:ser><c:tx><c:v>Q1</c:v></c:tx>
      <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>A</c:v></c:pt><c:pt idx="1"><c:v>B</c:v></c:pt></c:strCache></c:strRef></c:cat>
      <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="1"><c:v>20</c:v></c:pt></c:numCache></c:numRef></c:val>
    </c:ser>
  </c:barChart></c:plotArea>
</c:chart></c:chartSpace>`;

const OVERSIZED_IDX_CHART_XML = `<c:chartSpace><c:chart>
  <c:title><c:tx><c:rich><a:p><a:r><a:t>Bad Chart</a:t></a:r></a:p></c:rich></c:tx></c:title>
  <c:plotArea><c:barChart>
    <c:ser><c:tx><c:v>Huge</c:v></c:tx>
      <c:val><c:numRef><c:numCache>
        <c:ptCount val="999999999"/>
        <c:pt idx="999999999"><c:v>42</c:v></c:pt>
      </c:numCache></c:numRef></c:val>
    </c:ser>
  </c:barChart></c:plotArea>
</c:chart></c:chartSpace>`;

describe("Phase 101-3: #1390 Office chart data limits", () => {
  it("caps pt idx, negative idx, point count, and series count before allocating arrays", () => {
    const hugeIdx = parseOoxmlChartXml(OVERSIZED_IDX_CHART_XML);
    expect(hugeIdx.type).toBe("unsupported");
    expect(hugeIdx.unsupportedType).toBe("limitExceeded");
    expect(hugeIdx.series).toEqual([]);
    expect(hugeIdx.warnings?.[0]).toMatch(/index 999999999 exceeds limit/i);

    const exactLimitIdx = parseOoxmlChartXml(
      `<c:barChart><c:ser><c:val><c:numCache><c:pt idx="${OOXML_CHART_MAX_POINT_INDEX}"><c:v>1</c:v></c:pt></c:numCache></c:val></c:ser></c:barChart>`,
    );
    expect(exactLimitIdx.unsupportedType).toBe("limitExceeded");
    expect(exactLimitIdx.series).toEqual([]);

    const negIdx = parseOoxmlChartXml(
      `<c:barChart><c:ser><c:val><c:numCache><c:pt idx="-1"><c:v>1</c:v></c:pt></c:numCache></c:val></c:ser></c:barChart>`,
    );
    expect(negIdx.unsupportedType).toBe("limitExceeded");

    const tooManyPts = `<c:barChart><c:ser><c:val>${"<c:v>1</c:v>".repeat(OOXML_CHART_MAX_POINTS + 1)}</c:val></c:ser></c:barChart>`;
    const ptsRes = parseOoxmlChartXml(tooManyPts);
    expect(ptsRes.unsupportedType).toBe("limitExceeded");
    expect(ptsRes.warnings?.[0]).toMatch(/point count/i);

    const tooManySeries = `<c:barChart>${"<c:ser><c:val><c:v>1</c:v></c:val></c:ser>".repeat(OOXML_CHART_MAX_SERIES + 1)}</c:barChart>`;
    const serRes = parseOoxmlChartXml(tooManySeries);
    expect(serRes.unsupportedType).toBe("limitExceeded");
    expect(serRes.warnings?.[0]).toMatch(/series count/i);

    // Valid sparse pt idx within limit AND absurd c:ptCount attribute do not fail.
    const validSparse = parseOoxmlChartXml(
      `<c:barChart><c:ser><c:val><c:numCache><c:ptCount val="999999999"/><c:pt idx="0"><c:v>10</c:v></c:pt><c:pt idx="2"><c:v>30</c:v></c:pt></c:numCache></c:val></c:ser></c:barChart>`,
    );
    expect(validSparse.type).toBe("bar");
    expect(validSparse.series[0]?.values).toEqual([10, Number.NaN, 30]);
    expect(validSparse.warnings).toBeUndefined();
  });

  it("skips only oversized chart with warning in DOCX while keeping valid chart and text", async () => {
    const docxBytes = buildZip({
      "[Content_Types].xml": "<Types/>",
      "_rels/.rels":
        '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
      "word/_rels/document.xml.rels": `<Relationships>
        <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart1.xml"/>
        <Relationship Id="rIdChart2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="charts/chart2.xml"/>
      </Relationships>`,
      "word/document.xml": `<w:document><w:body>
        <w:p><w:r><w:t>Report Intro</w:t></w:r></w:p>
        <w:p><w:r><w:drawing><wp:extent cx="3000000" cy="2000000"/><c:chart r:id="rIdChart1"/></w:drawing></w:r></w:p>
        <w:p><w:r><w:drawing><wp:extent cx="3000000" cy="2000000"/><c:chart r:id="rIdChart2"/></w:drawing></w:r></w:p>
      </w:body></w:document>`,
      "word/charts/chart1.xml": VALID_BAR_CHART_XML,
      "word/charts/chart2.xml": OVERSIZED_IDX_CHART_XML,
    });
    const doc = await parseDocxArchive(docxBytes, "charts.docx");
    expect(doc.warnings?.some((w) => w.includes("chart2.xml") && /exceeds limit/i.test(w))).toBe(
      true,
    );
    const chartBlocks = doc.blocks.filter((b) => b.kind === "chart");
    expect(chartBlocks).toHaveLength(2);
    expect(chartBlocks[0]?.chart.type).toBe("bar");
    expect(chartBlocks[0]?.chart.series[0]?.values).toEqual([10, 20]);
    expect(chartBlocks[1]?.chart.type).toBe("unsupported");
    expect(chartBlocks[1]?.chart.unsupportedType).toBe("limitExceeded");
  });

  it("skips only oversized chart with warning in PPTX while keeping valid slide chart", async () => {
    const pptxBytes = buildZip({
      "[Content_Types].xml": "<Types/>",
      "ppt/presentation.xml": `<p:presentation><p:sldSz cx="9144000" cy="6858000"/><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      "ppt/_rels/presentation.xml.rels": `<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/></Relationships>`,
      "ppt/slides/_rels/slide1.xml.rels": `<Relationships>
        <Relationship Id="rIdC1" Target="../charts/chart1.xml"/>
        <Relationship Id="rIdC2" Target="../charts/chart2.xml"/>
      </Relationships>`,
      "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
        <p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="3000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="rIdC1"/></a:graphicData></a:graphic></p:graphicFrame>
        <p:graphicFrame><p:xfrm><a:off x="3500000" y="0"/><a:ext cx="3000000" cy="2000000"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="rIdC2"/></a:graphicData></a:graphic></p:graphicFrame>
      </p:spTree></p:cSld></p:sld>`,
      "ppt/charts/chart1.xml": VALID_BAR_CHART_XML,
      "ppt/charts/chart2.xml": OVERSIZED_IDX_CHART_XML,
    });
    const pres = await parsePptxArchive(pptxBytes, "charts.pptx");
    expect(pres.warnings?.some((w) => w.includes("chart2.xml") && /exceeds limit/i.test(w))).toBe(
      true,
    );
    const charts = pres.slides[0]?.charts ?? [];
    expect(charts).toHaveLength(2);
    expect(charts[0]?.chart.series[0]?.values).toEqual([10, 20]);
    expect(charts[1]?.chart.unsupportedType).toBe("limitExceeded");
  });

  it("skips only oversized chart with warning in XLSX while keeping valid sheet chart", async () => {
    const xlsxBytes = buildZip({
      "[Content_Types].xml": "<Types/>",
      "xl/workbook.xml": `<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Sales</t></is></c></row></sheetData><drawing r:id="rIdD1"/></worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships><Relationship Id="rIdD1" Target="../drawings/drawing1.xml"/></Relationships>`,
      "xl/drawings/_rels/drawing1.xml.rels": `<Relationships>
        <Relationship Id="rIdC1" Target="../charts/chart1.xml"/>
        <Relationship Id="rIdC2" Target="../charts/chart2.xml"/>
      </Relationships>`,
      "xl/drawings/drawing1.xml": `<xdr:wsDr>
        <xdr:twoCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>4</xdr:col><xdr:row>8</xdr:row></xdr:to><c:chart r:id="rIdC1"/></xdr:twoCellAnchor>
        <xdr:twoCellAnchor><xdr:from><xdr:col>5</xdr:col><xdr:row>1</xdr:row></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:row>8</xdr:row></xdr:to><c:chart r:id="rIdC2"/></xdr:twoCellAnchor>
      </xdr:wsDr>`,
      "xl/charts/chart1.xml": VALID_BAR_CHART_XML,
      "xl/charts/chart2.xml": OVERSIZED_IDX_CHART_XML,
    });
    const wb = await parseXlsxArchive(xlsxBytes, "charts.xlsx");
    expect(wb.warnings?.some((w) => w.includes("chart2.xml") && /exceeds limit/i.test(w))).toBe(
      true,
    );
    const charts = wb.sheets[0]?.charts ?? [];
    expect(charts).toHaveLength(2);
    expect(charts[0]?.chart?.series[0]?.values).toEqual([10, 20]);
    expect(charts[1]?.chart).toBeNull();
  });
});

describe("Phase 101-3: #1473 horizontal & stacked bar charts", () => {
  it("renders barDir='bar' horizontally with categories on Y axis and values on X axis", () => {
    const chart = parseOoxmlChartXml(`<c:barChart>
      <c:barDir val="bar"/><c:grouping val="clustered"/>
      <c:ser><c:tx><c:v>Score</c:v></c:tx>
        <c:cat><c:v>Alpha</c:v><c:v>Beta</c:v></c:cat>
        <c:val><c:v>25</c:v><c:v>100</c:v></c:val>
      </c:ser>
    </c:barChart>`);
    const rec = createRecordingCtx();
    renderOoxmlChartToCanvas(rec.ctx, chart, { x: 0, y: 0, width: 320, height: 180 });
    // Filter out background rect (w=320) and legend swatch (7x7).
    const bars = rec.rects.filter((r) => r.w !== 320 && !(r.w === 7 && r.h === 7));
    expect(bars).toHaveLength(2);
    // Horizontal: Beta bar is 4x wider than Alpha bar, and both share the same left x (zeroX) and equal bar heights.
    expect(bars[1]?.w).toBeCloseTo((bars[0]?.w ?? 0) * 4, 3);
    expect(bars[0]?.x).toBeCloseTo(bars[1]?.x ?? -1, 3);
    expect(bars[0]?.h).toBeCloseTo(bars[1]?.h ?? -1, 3);
    // The default minMax axis puts the first category at the bottom, next to the value axis (#2915).
    expect((bars[1]?.y ?? 0) < (bars[0]?.y ?? 0)).toBe(true);
    // Category labels sit left of the plot area with right alignment.
    expect(rec.texts.find((t) => t.text === "Alpha")?.align).toBe("right");
    expect(rec.texts.find((t) => t.text === "Beta")?.align).toBe("right");
    // Bottom value ticks include 0, 50, 100.
    expect(rec.texts.some((t) => t.text === "100" && t.align === "center")).toBe(true);
  });

  it("stacks vertical bars and fits axis range to stacked totals", () => {
    const chart = parseOoxmlChartXml(`<c:barChart>
      <c:barDir val="col"/><c:grouping val="stacked"/>
      <c:ser><c:tx><c:v>S1</c:v></c:tx><c:cat><c:v>Q1</c:v><c:v>Q2</c:v></c:cat><c:val><c:v>10</c:v><c:v>15</c:v></c:val></c:ser>
      <c:ser><c:tx><c:v>S2</c:v></c:tx><c:val><c:v>20</c:v><c:v>25</c:v></c:val></c:ser>
    </c:barChart>`);
    const rec = createRecordingCtx();
    renderOoxmlChartToCanvas(rec.ctx, chart, { x: 0, y: 0, width: 320, height: 180 });
    const bars = rec.rects.filter((r) => r.w !== 320 && !(r.w === 7 && r.h === 7));
    expect(bars).toHaveLength(4);
    // Q1: S1 (bars[0]) and S2 (bars[1]) share same X and S2 sits directly on top of S1.
    expect(bars[0]?.x).toBeCloseTo(bars[1]?.x ?? -1, 3);
    expect((bars[1]?.y ?? 0) + (bars[1]?.h ?? 0)).toBeCloseTo(bars[0]?.y ?? -1, 3);
    // Q2 total is 40 (max), so axis max tick label is "40".
    expect(rec.texts.some((t) => t.text === "40" && t.align === "right")).toBe(true);
    // Q2 stacked height fills full plot height (180 - 12 - 38 = 130).
    expect((bars[2]?.h ?? 0) + (bars[3]?.h ?? 0)).toBeCloseTo(130, 3);
  });

  it("normalizes percentStacked bars to 0..100% and handles horizontal stacking", () => {
    const chart = parseOoxmlChartXml(`<c:barChart>
      <c:barDir val="bar"/><c:grouping val="percentStacked"/>
      <c:ser><c:tx><c:v>A</c:v></c:tx><c:cat><c:v>R1</c:v></c:cat><c:val><c:v>1</c:v></c:val></c:ser>
      <c:ser><c:tx><c:v>B</c:v></c:tx><c:val><c:v>3</c:v></c:val></c:ser>
    </c:barChart>`);
    const rec = createRecordingCtx();
    renderOoxmlChartToCanvas(rec.ctx, chart, { x: 0, y: 0, width: 320, height: 160 });
    const bars = rec.rects.filter((r) => r.w !== 320 && !(r.w === 7 && r.h === 7));
    expect(bars).toHaveLength(2);
    // Horizontal stacked: share same y, B starts where A ends, A=25% / B=75%, total = plotW (320 - 52 - 14 = 254).
    expect(bars[0]?.y).toBeCloseTo(bars[1]?.y ?? -1, 3);
    expect(bars[1]?.x).toBeCloseTo((bars[0]?.x ?? 0) + (bars[0]?.w ?? 0), 3);
    expect(bars[1]?.w).toBeCloseTo((bars[0]?.w ?? 0) * 3, 3);
    expect((bars[0]?.w ?? 0) + (bars[1]?.w ?? 0)).toBeCloseTo(254, 3);
    expect(rec.texts.some((t) => t.text === "100%")).toBe(true);
    expect(rec.texts.some((t) => t.text === "50%")).toBe(true);
    expect(rec.texts.some((t) => t.text === "0%")).toBe(true);
  });

  it("separates positive and negative stacks cleanly around zero baseline", () => {
    const chart = parseOoxmlChartXml(`<c:barChart>
      <c:barDir val="col"/><c:grouping val="stacked"/>
      <c:ser><c:tx><c:v>P</c:v></c:tx><c:cat><c:v>C1</c:v></c:cat><c:val><c:v>20</c:v></c:val></c:ser>
      <c:ser><c:tx><c:v>N</c:v></c:tx><c:val><c:v>-20</c:v></c:val></c:ser>
    </c:barChart>`);
    const rec = createRecordingCtx();
    renderOoxmlChartToCanvas(rec.ctx, chart, { x: 0, y: 0, width: 320, height: 180 });
    const bars = rec.rects.filter((r) => r.w !== 320 && !(r.w === 7 && r.h === 7));
    expect(bars).toHaveLength(2);
    // Positive bar ends at zeroY, negative bar starts at zeroY.
    expect((bars[0]?.y ?? 0) + (bars[0]?.h ?? 0)).toBeCloseTo(bars[1]?.y ?? -1, 3);
    expect(rec.texts.some((t) => t.text === "20" && t.align === "right")).toBe(true);
    expect(rec.texts.some((t) => t.text === "-20" && t.align === "right")).toBe(true);
  });
});

describe("Phase 101-3: #1599 combo chart secondary axis", () => {
  it("renders secondary line series on its own scale with right-side ticks", () => {
    const chart = parseOoxmlChartXml(`<c:chartSpace><c:chart>
      <c:title><c:tx><c:rich><a:p><a:r><a:t>Revenue vs Ratio</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea>
        <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
          <c:ser><c:tx><c:v>Revenue</c:v></c:tx>
            <c:cat><c:v>Jan</c:v><c:v>Feb</c:v><c:v>Mar</c:v></c:cat>
            <c:val><c:v>1000</c:v><c:v>1200</c:v><c:v>900</c:v></c:val>
          </c:ser>
          <c:axId val="1"/><c:axId val="2"/>
        </c:barChart>
        <c:lineChart>
          <c:ser><c:tx><c:v>Ratio</c:v></c:tx>
            <c:val><c:v>0.1</c:v><c:v>0.3</c:v><c:v>0.2</c:v></c:val>
          </c:ser>
          <c:axId val="3"/><c:axId val="4"/>
        </c:lineChart>
        <c:catAx><c:axId val="1"/><c:axPos val="b"/></c:catAx>
        <c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="1200"/></c:scaling><c:axPos val="l"/></c:valAx>
        <c:catAx><c:axId val="3"/><c:axPos val="t"/></c:catAx>
        <c:valAx><c:axId val="4"/><c:scaling><c:min val="0"/><c:max val="0.3"/></c:scaling><c:axPos val="r"/></c:valAx>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`);

    expect(chart.hasSecondaryAxis).toBe(true);
    expect(chart.series[0]?.axis).toBeUndefined();
    expect(chart.series[1]?.axis).toBe("secondary");

    const rec = createRecordingCtx();
    renderOoxmlChartToCanvas(rec.ctx, chart, { x: 0, y: 0, width: 360, height: 200 });

    // Primary left ticks (1200, 600, 0) & secondary right ticks (0.3, 0.15, 0).
    expect(rec.texts.some((t) => t.text === "1200" && t.align === "right")).toBe(true);
    expect(rec.texts.some((t) => t.text === "0.3" && t.align === "left")).toBe(true);
    expect(rec.texts.some((t) => t.text === "0.15" && t.align === "left")).toBe(true);

    // Secondary line path is lines[1] (lines[0] is axis frame).
    // Plot Y = 24, Plot H = 200 - 24 - 38 = 138.
    const linePath = rec.lines[1] ?? [];
    expect(linePath).toHaveLength(3);
    // 0.1 -> 2/3 down, 0.3 -> top (y = 24), 0.2 -> 1/3 down.
    expect(linePath[0]?.y).toBeCloseTo(24 + (2 / 3) * 138, 2);
    expect(linePath[1]?.y).toBeCloseTo(24, 2);
    expect(linePath[2]?.y).toBeCloseTo(24 + (1 / 3) * 138, 2);
  });

  it("treats a second c:valAx without axPos as secondary", () => {
    const chart = parseOoxmlChartXml(`<c:plotArea>
      <c:barChart><c:ser><c:val><c:v>500</c:v><c:v>1000</c:v></c:val></c:ser><c:axId val="10"/><c:axId val="20"/></c:barChart>
      <c:lineChart><c:ser><c:val><c:v>0.2</c:v><c:v>0.8</c:v></c:val></c:ser><c:axId val="10"/><c:axId val="30"/></c:lineChart>
      <c:valAx><c:axId val="20"/></c:valAx>
      <c:valAx><c:axId val="30"/></c:valAx>
    </c:plotArea>`);
    expect(chart.hasSecondaryAxis).toBe(true);
    expect(chart.series[1]?.axis).toBe("secondary");
  });
});
