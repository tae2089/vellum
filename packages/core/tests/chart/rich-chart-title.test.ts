import { expect, test } from "vitest";
import { resolveChartTheme } from "../../src/adapters/office-chart/theme-fill.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "../../src/adapters/office-chart-render.js";

const title =
  '<c:title><c:tx><c:rich><a:p><a:r><a:rPr b="1"><a:solidFill><a:srgbClr val="CC2211"/></a:solidFill></a:rPr><a:t>Red</a:t></a:r><a:r><a:rPr b="0"/><a:t> Title</a:t></a:r></a:p><a:p><a:r><a:t>New line</a:t></a:r></a:p></c:rich></c:tx></c:title>';

test("#3749 uses theme colors and modifiers on the requested run only", () => {
  const themed = title.replace(
    '<a:srgbClr val="CC2211"/>',
    '<a:schemeClr val="accent2"><a:lumMod val="50000"/></a:schemeClr>',
  );
  const chart = parseOoxmlChartXml(
    `<c:chart>${themed}<c:plotArea><c:barChart><c:ser><c:val><c:v>3</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart>`,
  );
  const painted = resolveChartTheme(chart, new Map([["accent2", "#c00000"]]));
  expect(painted.titleRuns?.[0]?.[0]?.style).toMatchObject({ bold: true, color: "#600000" });
  expect(painted.titleRuns?.[0]?.[1]?.style).toEqual({ bold: false });
  expect(chart.titleRuns?.[0]?.[0]?.style?.color).toBeUndefined();
  expect(resolveChartTheme(chart, new Map()).titleRuns?.[0]?.[0]?.style?.color).toBeUndefined();
});

test("#3396 chart title preserves a colored bold run, normal run, and paragraph break", () => {
  const chart = parseOoxmlChartXml(
    `<c:chart>${title}<c:plotArea><c:barChart><c:ser><c:val><c:v>3</c:v></c:val></c:ser></c:barChart></c:plotArea></c:chart>`,
  );
  expect(chart.title).toBe("Red Title\nNew line");
  const draws: Array<{ t: string; x: number; y: number; font: string; ink: string }> = [];
  const ctx = {
    font: "",
    fillStyle: "",
    save() {},
    restore() {},
    beginPath() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    moveTo() {},
    lineTo() {},
    measureText: (s: string) => ({ width: s.length * 6 }),
    fillText(t: string, x: number, y: number) {
      draws.push({ t, x, y, font: this.font, ink: this.fillStyle });
    },
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 400,
    height: 250,
  });
  const red = draws.find(({ t }) => t === "Red");
  const rest = draws.find(({ t }) => t.trim() === "Title");
  const next = draws.find(({ t }) => t === "New line");
  expect(red).toMatchObject({ ink: "#cc2211", font: expect.stringMatching(/(?:bold|700)/) });
  expect(rest?.ink).toBe("#0f172a");
  expect(rest?.x).toBeGreaterThan(red?.x ?? Infinity);
  expect(rest?.y).toBe(red?.y);
  expect(next?.y).toBeGreaterThan(red?.y ?? Infinity);
});
