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

test("#4301 major ticks come from the real chart-axis child", () => {
  const axis = `
    <!-- <c:majorTickMark val="out"/> -->
    <![CDATA[<c:majorTickMark val="none"/>]]>
    <c:extLst><c:ext><c:majorTickMark val="cross"/></c:ext></c:extLst>
    <foreign:majorTickMark val="out"/>
    <c:majorTickMark xmlns:c="urn:foreign" val="out"/>
    <c:majorTickMark custom-val="cross" note="a > b" val="in"></c:majorTickMark>
  `;
  const chart = parseOoxmlChartXml(
    `<c:chartSpace><c:chart><c:plotArea><c:barChart/><c:catAx>${axis}</c:catAx></c:plotArea></c:chart></c:chartSpace>`,
  );
  expect(chart.catAxis?.majorTickMark).toBe("in");
});

test("#4301 accepts the chart namespace declaration inherited from the parent axis", () => {
  const chartNs = "http://schemas.openxmlformats.org/drawingml/2006/chart";
  const chart = parseOoxmlChartXml(
    `<c:chartSpace><c:chart><c:plotArea><c:barChart/>
      <c:catAx xmlns:q="${chartNs}"><q:majorTickMark val="cross"/></c:catAx>
      <c:valAx xmlns:c="urn:foreign"><c:majorTickMark val="out"/></c:valAx>
    </c:plotArea></c:chart></c:chartSpace>`,
  );
  expect(chart.catAxis?.majorTickMark).toBe("cross");
  expect(chart.valAxis?.majorTickMark).toBeUndefined();
});

test("#4301 leaves missing, invalid, and qualified or lookalike val attributes unset", () => {
  for (const attrs of ["", ' val="other"', ' custom-val="out"', ' q:val="in"']) {
    const chart = parseOoxmlChartXml(
      `<c:chartSpace><c:chart><c:plotArea><c:barChart/><c:catAx><c:majorTickMark${attrs}/></c:catAx></c:plotArea></c:chart></c:chartSpace>`,
    );
    expect(chart.catAxis?.majorTickMark).toBeUndefined();
  }
});
