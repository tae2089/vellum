import { expect, test } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

function text(xml: string, locale?: "ko" | "en") {
  const labels: string[] = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    moveTo() {},
    lineTo() {},
    fillRect() {},
    strokeRect() {},
    fillText(t: string) {
      labels.push(t);
    },
    measureText: () => ({ width: 10 }),
  } as unknown as CanvasRenderingContext2D;
  renderOoxmlChartToCanvas(
    ctx,
    parseOoxmlChartXml(xml),
    { x: 0, y: 0, width: 400, height: 300 },
    locale,
  );
  return labels;
}

test("#3386 renders the chart notice in the caller locale and keeps English as the default", () => {
  const xml =
    "<c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>3</c:v></c:val></c:ser></c:barChart><c:radarChart/></c:plotArea></c:chart>";
  expect(text(xml)).toContain("Unsupported chart series: radarChart");
  expect(text(xml, "ko")).toContain("지원하지 않는 차트 계열: 방사형");
});

test("#3386 localizes the data-limit placeholder, without modifying public warnings", () => {
  const xml =
    '<c:barChart><c:ser><c:val><c:numLit><c:pt idx="1048576"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart>';
  expect(text(xml, "ko")).toContain("차트를 건너뛰었습니다(데이터 한도 초과)");
  expect(parseOoxmlChartXml(xml).warnings?.[0]).toBe(
    "Chart data point index 1048576 exceeds limit (0..9999).",
  );
});
