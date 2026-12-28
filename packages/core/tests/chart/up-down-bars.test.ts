import { expect, test } from "vitest";
import { PdfChartCanvas } from "../../src/adapters/office-chart/pdf-canvas.js";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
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

test("#3743 resolves a shared up/down bar gradient and pattern, and paints the gradient in PDF", () => {
  const themed = xml
    .replace(
      '<a:solidFill><a:srgbClr val="00AA55"/></a:solidFill>',
      '<a:gradFill><a:gsLst><a:gs pos="0"><a:schemeClr val="accent2"/></a:gs><a:gs pos="100000"><a:srgbClr val="21D765"/></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>',
    )
    .replace(
      '<a:solidFill><a:srgbClr val="CC4400"/></a:solidFill>',
      '<a:pattFill prst="ltDnDiag"><a:fgClr><a:srgbClr val="991600"/></a:fgClr><a:bgClr><a:srgbClr val="FFE67E"/></a:bgClr></a:pattFill>',
    );
  const parsed = parseOoxmlChartXml(themed);
  const chart = resolveChartTheme(parsed, new Map([["accent2", "#1623a5"]]));
  const paint = chart.series[0]?.upDownBars;
  expect(paint?.up.fancy?.gradient?.stops.map(({ color }) => color)).toEqual([
    "#1623a5",
    "#21d765",
  ]);
  expect(paint?.down.fancy?.pattern?.preset).toBe("ltDnDiag");
  expect(chart.series[1]?.upDownBars).toBe(paint);
  const cmds: string[] = [];
  const ctx = new PdfChartCanvas(cmds, 300, (t) => ({ font: "/F1", literal: `(${t})` }));
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  const fills = cmds.filter((cmd) => cmd.endsWith(" h f")).map((cmd) => cmd.split(" rg ")[0]);
  expect(new Set(fills).size).toBeGreaterThanOrEqual(30);
});

test("#3390 a single line does not claim to draw a two-series accessory", () => {
  const single = xml.replace("<c:ser><c:val><c:v>4</c:v><c:v>2</c:v></c:val></c:ser>", "");
  expect(parseOoxmlChartXml(single).omittedFeatures).toContain("up/down bars");
});
