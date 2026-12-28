import { describe, expect, it, vi } from "vitest";
import {
  drawPptxPresetShape,
  evaluateDataBarRatio,
  formatOmmlToPlainText,
  parseConditionalFormatting,
  parseOmmlMath,
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../src/adapters/office-charts-omml.js";

function createMockCtx() {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    fillText: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    rect: vi.fn(),
    roundRect: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    font: "",
    textAlign: "left",
  } as unknown as CanvasRenderingContext2D;
}

describe("office-charts-omml", () => {
  it("parses and renders OOXML bar, line, and pie charts", () => {
    const barXml = `<c:chartSpace>
      <c:title><c:tx><c:rich><a:t>Q4 Revenue</a:t></c:rich></c:tx></c:title>
      <c:barChart>
        <c:ser>
          <c:tx><c:v>2026</c:v></c:tx>
          <c:cat><c:v>Oct</c:v><c:v>Nov</c:v><c:v>Dec</c:v></c:cat>
          <c:val><c:v>10</c:v><c:v>25</c:v><c:v>40</c:v></c:val>
        </c:ser>
      </c:barChart>
    </c:chartSpace>`;
    const chart = parseOoxmlChartXml(barXml);
    expect(chart.type).toBe("bar");
    expect(chart.title).toBe("Q4 Revenue");
    expect(chart.series[0]).toEqual({
      name: "2026",
      categories: ["Oct", "Nov", "Dec"],
      values: [10, 25, 40],
    });

    const ctx = createMockCtx();
    renderOoxmlChartToCanvas(ctx, chart, { x: 0, y: 0, width: 320, height: 180 });
    expect(ctx.fillRect).toHaveBeenCalledTimes(5); // background + 3 bars + legend swatch (#1027)

    const lineChart = parseOoxmlChartXml(
      `<c:lineChart><c:ser><c:val><c:v>1</c:v><c:v>3</c:v></c:val></c:ser></c:lineChart>`,
    );
    expect(lineChart.type).toBe("line");
    renderOoxmlChartToCanvas(ctx, lineChart, { x: 0, y: 0, width: 200, height: 100 });
    expect(ctx.stroke).toHaveBeenCalled();

    const pieChart = parseOoxmlChartXml(
      `<c:pieChart><c:ser><c:val><c:v>30</c:v><c:v>70</c:v></c:val></c:ser></c:pieChart>`,
    );
    expect(pieChart.type).toBe("pie");
    vi.mocked(ctx.arc).mockClear(); // The line chart above draws its point markers with arcs.
    renderOoxmlChartToCanvas(ctx, pieChart, { x: 0, y: 0, width: 200, height: 200 });
    expect(ctx.arc).toHaveBeenCalledTimes(2);
  });

  it("parses OMML math expressions into readable AST and plain text", () => {
    const omml = `<m:oMath>
      <m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>
      <m:r><m:t>+</m:t></m:r>
      <m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>
      <m:rad><m:e><m:r><m:t>y</m:t></m:r></m:e></m:rad>
    </m:oMath>`;
    const nodes = parseOmmlMath(omml);
    expect(formatOmmlToPlainText(nodes)).toBe("(a/b)+x^2√(y)");
  });

  it("parses XLSX conditional formatting rules and computes dataBar ratios", () => {
    const sheetXml = `<worksheet>
      <conditionalFormatting sqref="B2:B10">
        <cfRule type="colorScale" priority="1"><colorScale><color rgb="FFF8696B"/><color rgb="FF63BE7B"/></colorScale></cfRule>
      </conditionalFormatting>
      <conditionalFormatting sqref="C2:C10">
        <cfRule type="dataBar" priority="2"><dataBar><color rgb="FF638EC6"/></dataBar></cfRule>
      </conditionalFormatting>
    </worksheet>`;
    const rules = parseConditionalFormatting(sheetXml);
    expect(rules).toHaveLength(2);
    expect(rules[0]).toEqual({
      sqref: "B2:B10",
      type: "colorScale",
      colors: ["#F8696B", "#63BE7B"],
      priority: 1,
    });
    expect(rules[1]?.type).toBe("dataBar");
    expect(evaluateDataBarRatio(50, 0, 100)).toBe(0.5);
    expect(evaluateDataBarRatio(150, 0, 100)).toBe(1);
  });

  it("draws PPTX preset shapes on canvas", () => {
    const ctx = createMockCtx();
    drawPptxPresetShape(ctx, "ellipse", { x: 0, y: 0, width: 80, height: 60 }, { fill: "#2563eb" });
    drawPptxPresetShape(ctx, "triangle", { x: 0, y: 0, width: 60, height: 60 }, { stroke: "#000" });
    drawPptxPresetShape(
      ctx,
      "rightArrow",
      { x: 0, y: 0, width: 100, height: 40 },
      { fill: "#10b981" },
    );
    drawPptxPresetShape(ctx, "roundRect", { x: 0, y: 0, width: 100, height: 40 }, { fill: "#eee" });
    expect(ctx.ellipse).toHaveBeenCalledTimes(1);
    expect(ctx.roundRect).toHaveBeenCalledTimes(1);
    expect(ctx.fill).toHaveBeenCalledTimes(3);
    expect(ctx.stroke).toHaveBeenCalledTimes(1);
  });
});
