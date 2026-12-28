import { expect, test, vi } from "vitest";
import { drawVerticalAxes } from "../../src/adapters/office-chart-axes.js";
import { parseOoxmlChartXml } from "../../src/adapters/office-chart-parser.js";

test("#2666 chart frame and axis tick styles survive parsing and tick geometry", () => {
  const chart = parseOoxmlChartXml(
    '<c:chartSpace><c:roundedCorners val="1"/><c:chart><c:plotArea><c:barChart/><c:catAx><c:majorTickMark val="cross"/></c:catAx><c:valAx><c:majorTickMark val="out"/></c:valAx></c:plotArea></c:chart><c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="FF2200"/></a:solidFill></a:ln></c:spPr></c:chartSpace>',
  );
  expect(chart.frame).toMatchObject({ rounded: true, strokeColor: "#ff2200", strokeWidth: 1.5 });
  expect(chart.catAxis?.majorTickMark).toBe("cross");
  expect(chart.valAxis?.majorTickMark).toBe("out");
  const ctx = {
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
  drawVerticalAxes(
    ctx,
    ["A"],
    { minVal: 0, maxVal: 4 },
    null,
    false,
    { x: 20, y: 10, w: 100, h: 100 },
    { categoryAxis: chart.catAxis, valueAxis: chart.valAxis, hideCategoryLabels: true },
  );
  expect(ctx.moveTo).toHaveBeenCalledWith(70, 107);
  expect(ctx.lineTo).toHaveBeenCalledWith(70, 113);
  expect(ctx.lineTo).toHaveBeenCalledWith(17, 110);
});
