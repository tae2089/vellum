import { describe, expect, it, vi } from "vitest";
import {
  formatChartCategory,
  formatChartNumber,
  formatExcelSerialDate,
  truncateWithEllipsis,
} from "../src/adapters/office-chart-format.js";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../src/adapters/office-charts-omml.js";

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
  baseline: string;
  fillStyle: string;
  rotated: boolean;
}

interface RecordedArc {
  x: number;
  y: number;
  r: number;
  fillStyle: string;
}

interface RecordedStroke {
  points: Array<{ x: number; y: number }>;
  strokeStyle: string;
}

function createSpyCtx() {
  const rects: RecordedRect[] = [];
  const texts: RecordedText[] = [];
  const arcs: RecordedArc[] = [];
  const strokes: RecordedStroke[] = [];
  let currentPath: Array<{ x: number; y: number }> = [];
  let pendingArc: { x: number; y: number; r: number } | null = null;
  let tx = 0;
  let ty = 0;
  let rot = 0;
  const stack: Array<{
    tx: number;
    ty: number;
    rot: number;
    textAlign: string;
    textBaseline: string;
    fillStyle: string;
    strokeStyle: string;
  }> = [];

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {
      stack.push({
        tx,
        ty,
        rot,
        textAlign: this.textAlign,
        textBaseline: this.textBaseline,
        fillStyle: this.fillStyle,
        strokeStyle: this.strokeStyle,
      });
    },
    restore() {
      const s = stack.pop();
      if (!s) return;
      tx = s.tx;
      ty = s.ty;
      rot = s.rot;
      this.textAlign = s.textAlign;
      this.textBaseline = s.textBaseline;
      this.fillStyle = s.fillStyle;
      this.strokeStyle = s.strokeStyle;
    },
    translate(x: number, y: number) {
      tx += x;
      ty += y;
    },
    rotate(angle: number) {
      rot += angle;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, fillStyle: this.fillStyle });
    },
    strokeRect: vi.fn(),
    fillText(text: string, x: number, y: number) {
      texts.push({
        text,
        x: tx + x,
        y: ty + y,
        align: this.textAlign,
        baseline: this.textBaseline,
        fillStyle: this.fillStyle,
        rotated: Math.abs(rot) > 0.001,
      });
    },
    beginPath() {
      currentPath = [];
      pendingArc = null;
    },
    moveTo(x: number, y: number) {
      currentPath.push({ x, y });
    },
    lineTo(x: number, y: number) {
      currentPath.push({ x, y });
    },
    arc(x: number, y: number, r: number) {
      pendingArc = { x, y, r };
    },
    closePath: vi.fn(),
    fill() {
      if (pendingArc) {
        arcs.push({ ...pendingArc, fillStyle: this.fillStyle });
        pendingArc = null;
      }
    },
    stroke() {
      strokes.push({ points: currentPath, strokeStyle: this.strokeStyle });
      currentPath = [];
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, rects, texts, arcs, strokes };
}

describe("Phase 101-4: #1600 pie chart category legend, slice colors, and data labels", () => {
  it("renders RED/GREEN/YELLOW legend items with slice colors and value data labels instead of series name", () => {
    const xml = `<c:chartSpace><c:chart>
      <c:title><c:tx><c:rich><a:p><a:r><a:t>Traffic Mix</a:t></a:r></a:p></c:rich></c:tx></c:title>
      <c:plotArea>
        <c:pieChart>
          <c:ser>
            <c:tx><c:v>PIE</c:v></c:tx>
            <c:dPt><c:idx val="0"/><c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr></c:dPt>
            <c:dPt><c:idx val="1"/><c:spPr><a:solidFill><a:srgbClr val="00AA00"/></a:solidFill></c:spPr></c:dPt>
            <c:dPt><c:idx val="2"/><c:spPr><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></c:spPr></c:dPt>
            <c:dLbls><c:showVal val="1"/></c:dLbls>
            <c:cat><c:strRef><c:strCache>
              <c:pt idx="0"><c:v>RED</c:v></c:pt>
              <c:pt idx="1"><c:v>GREEN</c:v></c:pt>
              <c:pt idx="2"><c:v>YELLOW</c:v></c:pt>
            </c:strCache></c:strRef></c:cat>
            <c:val><c:numRef><c:numCache>
              <c:pt idx="0"><c:v>50</c:v></c:pt>
              <c:pt idx="1"><c:v>30</c:v></c:pt>
              <c:pt idx="2"><c:v>20</c:v></c:pt>
            </c:numCache></c:numRef></c:val>
          </c:ser>
        </c:pieChart>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`;

    const chart = parseOoxmlChartXml(xml);
    expect(chart.series[0]?.pointColors).toEqual({
      0: "#ff0000",
      1: "#00aa00",
      2: "#ffff00",
    });
    expect(chart.series[0]?.showVal).toBe(true);

    const spy = createSpyCtx();
    renderOoxmlChartToCanvas(spy.ctx, chart, { x: 0, y: 0, width: 320, height: 220 });

    // Slices use exact c:dPt colors.
    expect(spy.arcs.map((a) => a.fillStyle)).toEqual(["#ff0000", "#00aa00", "#ffff00"]);

    // Legend shows categories with matching swatch colors and NOT single series name "PIE".
    const swatches = spy.rects.filter((r) => r.w === 7 && r.h === 7);
    expect(swatches.map((s) => s.fillStyle)).toEqual(["#ff0000", "#00aa00", "#ffff00"]);
    expect(spy.texts.some((t) => t.text === "RED")).toBe(true);
    expect(spy.texts.some((t) => t.text === "GREEN")).toBe(true);
    expect(spy.texts.some((t) => t.text === "YELLOW")).toBe(true);
    expect(spy.texts.some((t) => t.text === "PIE")).toBe(false);

    // Data labels are rendered with readable contrast (dark text on yellow slice).
    expect(spy.texts.find((t) => t.text === "50")?.fillStyle).toBe("#ffffff");
    expect(spy.texts.find((t) => t.text === "30")?.fillStyle).toBe("#ffffff");
    expect(spy.texts.find((t) => t.text === "20")?.fillStyle).toBe("#0f172a");
  });

  it("validates c:dPt idx against OOXML_CHART_MAX_POINT_INDEX and honors out-of-order idx values", () => {
    const outOfOrder = `<c:chartSpace><c:chart><c:plotArea><c:pieChart>
      <c:ser>
        <c:dPt><c:idx val="2"/><c:spPr><a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill></c:spPr></c:dPt>
        <c:dPt><c:idx val="0"/><c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr></c:dPt>
        <c:cat><c:v>A</c:v><c:v>B</c:v><c:v>C</c:v></c:cat>
        <c:val><c:v>10</c:v><c:v>20</c:v><c:v>30</c:v></c:val>
      </c:ser>
    </c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    expect(parseOoxmlChartXml(outOfOrder).series[0]?.pointColors).toEqual({
      2: "#ffff00",
      0: "#ff0000",
    });

    const malicious = `<c:chartSpace><c:chart><c:plotArea><c:pieChart>
      <c:ser><c:dPt><c:idx val="999999999"/><c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr></c:dPt>
        <c:val><c:v>10</c:v></c:val></c:ser>
    </c:pieChart></c:plotArea></c:chart></c:chartSpace>`;
    const chart = parseOoxmlChartXml(malicious);
    expect(chart.type).toBe("unsupported");
    expect(chart.unsupportedType).toBe("limitExceeded");
  });
});

describe("Phase 101-4: #1601 series colors, axis bounds/titles, formatting, tick precision, data labels", () => {
  it("applies explicit bar color, axis min/max 90..100, axis titles, and data labels", () => {
    const xml = `<c:chartSpace><c:chart>
      <c:plotArea>
        <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
          <c:ser>
            <c:tx><c:v>Score</c:v></c:tx>
            <c:spPr><a:solidFill><a:srgbClr val="DC2626"/></a:solidFill></c:spPr>
            <c:cat><c:v>A</c:v><c:v>B</c:v><c:v>C</c:v></c:cat>
            <c:val><c:v>92</c:v><c:v>95</c:v><c:v>98</c:v></c:val>
          </c:ser>
          <c:dLbls><c:showVal val="1"/></c:dLbls>
          <c:axId val="1"/><c:axId val="2"/>
        </c:barChart>
        <c:catAx><c:axId val="1"/><c:title><c:tx><c:rich><a:p><a:r><a:t>Group</a:t></a:r></a:p></c:rich></c:tx></c:title></c:catAx>
        <c:valAx><c:axId val="2"/>
          <c:scaling><c:min val="90"/><c:max val="100"/></c:scaling>
          <c:title><c:tx><c:rich><a:p><a:r><a:t>Points</a:t></a:r></a:p></c:rich></c:tx></c:title>
        </c:valAx>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`;

    const chart = parseOoxmlChartXml(xml);
    expect(chart.series[0]?.color).toBe("#dc2626");
    expect(chart.valAxis).toEqual({ min: 90, max: 100, title: "Points" });
    expect(chart.catAxis).toEqual({ title: "Group" });
    expect(chart.series[0]?.showVal).toBe(true);

    const spy = createSpyCtx();
    renderOoxmlChartToCanvas(spy.ctx, chart, { x: 0, y: 0, width: 360, height: 220 });

    const bars = spy.rects.filter((r) => r.w !== 360 && !(r.w === 7 && r.h === 7));
    expect(bars).toHaveLength(3);
    expect(bars.every((b) => b.fillStyle === "#dc2626")).toBe(true);
    // Relative to baseline 90: (98-90)/(92-90) = 4.0, (95-90)/(92-90) = 2.5
    expect(bars[2]?.h).toBeCloseTo((bars[0]?.h ?? 0) * 4, 2);
    expect(bars[1]?.h).toBeCloseTo((bars[0]?.h ?? 0) * 2.5, 2);

    // Axis bounds ticks & titles
    expect(spy.texts.some((t) => t.text === "100")).toBe(true);
    expect(spy.texts.some((t) => t.text === "95")).toBe(true);
    expect(spy.texts.some((t) => t.text === "90")).toBe(true);
    expect(spy.texts.some((t) => t.text === "Points" && t.rotated)).toBe(true);
    expect(spy.texts.some((t) => t.text === "Group")).toBe(true);

    // Data labels
    expect(spy.texts.some((t) => t.text === "92")).toBe(true);
    expect(spy.texts.some((t) => t.text === "98")).toBe(true);
  });

  it("formats yyyy-mm Excel date serials, 0% percent axis ticks, and explicit line stroke color", () => {
    const xml = `<c:chartSpace><c:chart>
      <c:plotArea>
        <c:lineChart>
          <c:ser>
            <c:tx><c:v>Rate</c:v></c:tx>
            <c:spPr><a:noFill/><a:ln><a:solidFill><a:srgbClr val="16A34A"/></a:solidFill></a:ln></c:spPr>
            <c:dLbls><c:showVal val="1"/></c:dLbls>
            <c:cat><c:numRef><c:numCache>
              <c:formatCode>yyyy-mm</c:formatCode>
              <c:pt idx="0"><c:v>45292</c:v></c:pt>
              <c:pt idx="1"><c:v>45323</c:v></c:pt>
              <c:pt idx="2"><c:v>45352</c:v></c:pt>
            </c:numCache></c:numRef></c:cat>
            <c:val><c:numRef><c:numCache>
              <c:formatCode>0%</c:formatCode>
              <c:pt idx="0"><c:v>0.1</c:v></c:pt>
              <c:pt idx="1"><c:v>0.25</c:v></c:pt>
              <c:pt idx="2"><c:v>0.5</c:v></c:pt>
            </c:numCache></c:numRef></c:val>
          </c:ser>
          <c:axId val="1"/><c:axId val="2"/>
        </c:lineChart>
        <c:dateAx><c:axId val="1"/><c:numFmt formatCode="yyyy-mm" sourceLinked="0"/></c:dateAx>
        <c:valAx><c:axId val="2"/><c:scaling><c:min val="0"/><c:max val="0.5"/></c:scaling><c:numFmt formatCode="0%" sourceLinked="0"/></c:valAx>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`;

    const chart = parseOoxmlChartXml(xml);
    expect(chart.series[0]?.color).toBe("#16a34a");
    expect(chart.catAxis?.numFmt).toBe("yyyy-mm");
    expect(chart.valAxis?.numFmt).toBe("0%");

    const spy = createSpyCtx();
    renderOoxmlChartToCanvas(spy.ctx, chart, { x: 0, y: 0, width: 360, height: 220 });

    // Line stroke uses explicit series color.
    expect(spy.strokes[1]?.strokeStyle).toBe("#16a34a");

    // Date serials formatted as yyyy-mm instead of raw serial integers.
    expect(spy.texts.some((t) => t.text === "2024-01")).toBe(true);
    expect(spy.texts.some((t) => t.text === "2024-02")).toBe(true);
    expect(spy.texts.some((t) => t.text === "2024-03")).toBe(true);
    expect(spy.texts.some((t) => t.text === "45292")).toBe(false);

    // Percent ticks preserve exact midpoint 25%.
    expect(spy.texts.some((t) => t.text === "50%" && t.align === "right")).toBe(true);
    expect(spy.texts.some((t) => t.text === "25%" && t.align === "right")).toBe(true);
    expect(spy.texts.some((t) => t.text === "0%" && t.align === "right")).toBe(true);

    // Data labels render formatted percentages.
    expect(spy.texts.some((t) => t.text === "10%" && t.align === "center")).toBe(true);
    expect(spy.texts.some((t) => t.text === "25%" && t.align === "center")).toBe(true);
    expect(spy.texts.some((t) => t.text === "50%" && t.align === "center")).toBe(true);
  });

  it("preserves tick precision for 0.25 and small values < 0.05 without collapsing to 0", () => {
    expect(formatChartNumber(0.25, undefined, { step: 0.25 })).toBe("0.25");
    expect(formatChartNumber(0.02, undefined, { step: 0.01 })).toBe("0.02");
    expect(formatChartNumber(0.01, undefined, { step: 0.01 })).toBe("0.01");
    expect(formatChartNumber(0.005, undefined, { step: 0.005 })).toBe("0.005");
    expect(formatChartNumber(0.0025, "0%", { step: 0.0025 })).toBe("0.25%");
    expect(formatChartNumber(0.005, "0%", { step: 0.0025 })).toBe("0.5%");
    expect(formatExcelSerialDate(45292, "yyyy-mm")).toBe("2024-01");
    expect(formatExcelSerialDate(45292, "yyyy-mm", true)).toBe("2028-01");
    expect(formatChartCategory("45323", "yyyy-mm")).toBe("2024-02");
  });
});

describe("Phase 101-4: #1602 long labels, hidden legend, vertical legend alignment, line point alignment", () => {
  it("hides legend when <c:legend> is omitted or deleted and renders 8 long Korean labels without raw 8-char slicing", () => {
    const districts = [
      "서울특별시 강남구",
      "서울특별시 서초구",
      "서울특별시 송파구",
      "서울특별시 마포구",
      "서울특별시 용산구",
      "서울특별시 종로구",
      "서울특별시 성동구",
      "서울특별시 영등포구",
    ];
    const xmlNoLegend = `<c:chartSpace><c:chart>
      <c:plotArea>
        <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
          <c:ser><c:tx><c:v>HiddenSeries</c:v></c:tx>
            <c:cat>${districts.map((d) => `<c:v>${d}</c:v>`).join("")}</c:cat>
            <c:val>${districts.map((_, i) => `<c:v>${(i + 1) * 10}</c:v>`).join("")}</c:val>
          </c:ser>
        </c:barChart>
      </c:plotArea>
    </c:chart></c:chartSpace>`;

    const chart = parseOoxmlChartXml(xmlNoLegend);
    expect(chart.showLegend).toBe(false);

    const spy = createSpyCtx();
    renderOoxmlChartToCanvas(spy.ctx, chart, { x: 0, y: 0, width: 380, height: 220 });

    // No legend swatch or series name drawn.
    expect(spy.rects.filter((r) => r.w === 7 && r.h === 7)).toHaveLength(0);
    expect(spy.texts.some((t) => t.text === "HiddenSeries")).toBe(false);

    // Every district is wrapped/rotated without bare ".slice(0, 8)" cut.
    const catTexts = spy.texts.filter((t) => t.text.includes("서울") || t.text.includes("구"));
    expect(catTexts.length).toBeGreaterThanOrEqual(8);
    expect(catTexts.some((t) => t.text === "서울특별시 강남")).toBe(false);
    expect(truncateWithEllipsis("서울특별시 강남구", 48, 9).endsWith("…")).toBe(true);

    // Explicit <c:legend><c:delete val="1"/></c:legend> also disables legend.
    const xmlDeletedLegend = xmlNoLegend.replace(
      "</c:chart>",
      '<c:legend><c:delete val="1"/></c:legend></c:chart>',
    );
    expect(parseOoxmlChartXml(xmlDeletedLegend).showLegend).toBe(false);
  });

  it("vertically aligns legend swatch center with legend text middle baseline", () => {
    const xml = `<c:chartSpace><c:chart>
      <c:plotArea>
        <c:barChart><c:barDir val="col"/>
          <c:ser><c:tx><c:v>Alpha</c:v></c:tx><c:cat><c:v>Q1</c:v></c:cat><c:val><c:v>10</c:v></c:val></c:ser>
        </c:barChart>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`;
    const spy = createSpyCtx();
    renderOoxmlChartToCanvas(spy.ctx, parseOoxmlChartXml(xml), {
      x: 0,
      y: 0,
      width: 300,
      height: 180,
    });
    const swatch = spy.rects.find((r) => r.w === 7 && r.h === 7);
    const label = spy.texts.find((t) => t.text === "Alpha");
    expect(swatch).toBeDefined();
    expect(label).toBeDefined();
    expect(label?.baseline).toBe("middle");
    expect((swatch?.y ?? 0) + (swatch?.h ?? 0) / 2).toBeCloseTo(label?.y ?? -1, 2);
  });

  it("aligns line chart points horizontally with category label centers and combo bar centers", () => {
    const lineXml = `<c:chartSpace><c:chart>
      <c:plotArea>
        <c:lineChart>
          <c:ser><c:tx><c:v>Trend</c:v></c:tx>
            <c:cat><c:v>One</c:v><c:v>Two</c:v><c:v>Three</c:v></c:cat>
            <c:val><c:v>10</c:v><c:v>30</c:v><c:v>20</c:v></c:val>
          </c:ser>
        </c:lineChart>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`;

    const spy = createSpyCtx();
    renderOoxmlChartToCanvas(spy.ctx, parseOoxmlChartXml(lineXml), {
      x: 0,
      y: 0,
      width: 350,
      height: 180,
    });
    const linePts = spy.strokes[1]?.points ?? [];
    expect(linePts).toHaveLength(3);
    const labelX = ["One", "Two", "Three"].map(
      (name) => spy.texts.find((t) => t.text === name)?.x ?? -1,
    );
    for (let i = 0; i < 3; i++) {
      expect(linePts[i]?.x).toBeCloseTo(labelX[i] ?? -999, 2);
    }

    // Combo chart: line points align with bar centers.
    const comboXml = `<c:chartSpace><c:chart>
      <c:plotArea>
        <c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
          <c:ser><c:tx><c:v>Bars</c:v></c:tx>
            <c:cat><c:v>X</c:v><c:v>Y</c:v><c:v>Z</c:v></c:cat>
            <c:val><c:v>10</c:v><c:v>20</c:v><c:v>15</c:v></c:val>
          </c:ser>
        </c:barChart>
        <c:lineChart>
          <c:ser><c:tx><c:v>Line</c:v></c:tx><c:val><c:v>12</c:v><c:v>18</c:v><c:v>14</c:v></c:val></c:ser>
        </c:lineChart>
      </c:plotArea>
      <c:legend><c:legendPos val="b"/></c:legend>
    </c:chart></c:chartSpace>`;
    const comboSpy = createSpyCtx();
    renderOoxmlChartToCanvas(comboSpy.ctx, parseOoxmlChartXml(comboXml), {
      x: 0,
      y: 0,
      width: 350,
      height: 180,
    });
    const bars = comboSpy.rects.filter((r) => r.w !== 350 && !(r.w === 7 && r.h === 7));
    const comboLinePts = comboSpy.strokes[1]?.points ?? [];
    expect(bars).toHaveLength(3);
    expect(comboLinePts).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      const barCenter = (bars[i]?.x ?? 0) + (bars[i]?.w ?? 0) / 2;
      expect(comboLinePts[i]?.x).toBeCloseTo(barCenter, 2);
    }
  });
});
