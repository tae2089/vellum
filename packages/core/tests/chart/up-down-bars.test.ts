import { expect, test } from "vitest";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

const xml =
  '<c:lineChart><c:ser><c:val><c:v>1</c:v><c:v>5</c:v></c:val></c:ser><c:ser><c:val><c:v>4</c:v><c:v>2</c:v></c:val></c:ser><c:upDownBars><c:upBars><c:spPr><a:solidFill><a:srgbClr val="00AA55"/></a:solidFill></c:spPr></c:upBars><c:downBars><c:spPr><a:solidFill><a:srgbClr val="CC4400"/></a:solidFill></c:spPr></c:downBars></c:upDownBars></c:lineChart>';

test("#3390 up and down bars connect the first and last series at each category", () => {
  const chart = parseOoxmlChartXml(
    `<c:chartSpace><c:chart><c:plotArea>${xml}</c:plotArea></c:chart></c:chartSpace>`,
  );
  expect(chart.omittedFeatures).toBeUndefined();
  const ops: Array<{ color: string; h: number }> = [];
  const ctx = {
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    rect() {},
    clip() {},
    moveTo() {},
    lineTo() {},
    strokeRect() {},
    fillText() {},
    fillStyle: "",
    measureText: () => ({ width: 10 }),
    fillRect(_x: number, _y: number, _w: number, h: number) {
      ops.push({ color: this.fillStyle, h });
    },
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const up = ops.find(({ color }) => color === "#00aa55");
  const down = ops.find(({ color }) => color === "#cc4400");
  expect(up?.h).toBeGreaterThan(100);
  expect(down?.h).toBeCloseTo(up?.h ?? -1);
});

test("#3390 a single line does not claim to draw a two-series accessory", () => {
  const single = xml.replace("<c:ser><c:val><c:v>4</c:v><c:v>2</c:v></c:val></c:ser>", "");
  expect(parseOoxmlChartXml(single).omittedFeatures).toContain("up/down bars");
});
