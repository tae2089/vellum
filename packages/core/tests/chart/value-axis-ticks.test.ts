import { expect, test, vi } from "vitest";
import { formatValueAxisTick } from "../../src/adapters/office-chart/value-axis-ticks.js";
import { computeAxisRange } from "../../src/adapters/office-chart-axes.js";
import { formatChartNumber } from "../../src/adapters/office-chart-format.js";
import {
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
} from "../../src/adapters/office-charts-omml.js";

test("#2516 uses major units, display units, gridlines and a mixed-sign zero baseline", () => {
  const chart =
    parseOoxmlChartXml(`<c:chart><c:plotArea><c:barChart><c:ser><c:val><c:v>-1350</c:v><c:v>2500</c:v></c:val></c:ser></c:barChart>
  <c:catAx><c:delete val="1"/></c:catAx><c:valAx><c:majorGridlines/><c:majorUnit val="1000"/><c:dispUnits><c:builtInUnit val="thousands"/></c:dispUnits></c:valAx></c:plotArea></c:chart>`);
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    fillText: vi.fn(),
    measureText: () => ({ width: 20 }),
  };
  renderOoxmlChartToCanvas(ctx as unknown as CanvasRenderingContext2D, chart, {
    x: 0,
    y: 0,
    width: 500,
    height: 300,
  });
  expect(ctx.fillText.mock.calls.map(([text]) => text)).toEqual(["3", "2", "1", "0", "-1", "-2"]);
  const [, negative, positive] = ctx.fillRect.mock.calls;
  const zeroY = 12 + (264 * 3) / 5;
  expect(positive?.[1]).toBeGreaterThan(12);
  expect((positive?.[1] ?? 0) + (positive?.[3] ?? 0)).toBeCloseTo(zeroY);
  expect(negative?.[1]).toBeCloseTo(zeroY);
  expect(ctx.lineTo.mock.calls.filter(([x]) => x === 486).length).toBeGreaterThan(5);
});

test("#2516 keeps automatic column values below the next nice tick and honors fixed bounds", () => {
  const fixed = parseOoxmlChartXml(
    `<c:plotArea><c:barChart/><c:valAx><c:scaling><c:min val="0"/><c:max val="4"/></c:scaling></c:valAx></c:plotArea>`,
  );
  const automatic = parseOoxmlChartXml("<c:plotArea><c:barChart/><c:valAx/></c:plotArea>");
  const data = [{ name: "Amount", categories: [], values: [1, 4] }];
  expect(computeAxisRange(data, false, false, "bar", fixed.valAxis)).toMatchObject({
    minVal: 0,
    maxVal: 4,
  });
  expect(computeAxisRange(data, false, false, "bar", automatic.valAxis)).toEqual({
    minVal: 0,
    maxVal: 5,
    majorStep: 1,
  });
  const thousands = [{ name: "Amount", categories: [], values: [1000, 1200, 900] }];
  expect(computeAxisRange(thousands, false, false, "bar", automatic.valAxis)).toEqual({
    minVal: 0,
    maxVal: 1500,
    majorStep: 500,
  });
});

test("#2516 pads automatic line and stacked totals while keeping percentage bounds", () => {
  const axis = {};
  const base = { name: "Amount", categories: [], values: [1, 4] };
  expect(computeAxisRange([base], false, false, "line", axis)).toEqual({
    minVal: 0,
    maxVal: 5,
    majorStep: 1,
  });
  expect(computeAxisRange([base, base], true, false, "bar", axis)).toEqual({
    minVal: 0,
    maxVal: 10,
    majorStep: 2,
  });
  expect(computeAxisRange([base, base], true, true, "bar", axis)).toEqual({
    minVal: 0,
    maxVal: 100,
    majorStep: 25,
  });
});

test.each([undefined, "General"])("#4095 separates tiny General ticks (%s)", (format) => {
  const step = 1e-7;
  const labels = [-step, 0, step, 2 * step].map((value) =>
    formatChartNumber(value, format, { step }),
  );
  expect(labels).toEqual(["-1e-7", "0", "1e-7", "2e-7"]);
});

test("#4095 scales the precision along with the axis display units", () => {
  const axis = { displayUnit: 1000 };
  const labels = [-0.0001, 0, 0.0001, 0.0002].map((value) =>
    formatValueAxisTick(value, 0.0001, axis, false, undefined),
  );
  expect(labels).toEqual(["-1e-7", "0", "1e-7", "2e-7"]);
});

test("#4095 preserves fractional intervals, nonzero offsets and subnormal ticks", () => {
  expect(formatChartNumber(1.25e-7, undefined, { step: 1.25e-7 })).toBe("1.25e-7");
  expect(formatChartNumber(1.0000001, undefined, { step: 1e-7 })).toBe("1.0000001");
  expect(formatChartNumber(1.0000002, undefined, { step: 1e-7 })).toBe("1.0000002");
  expect(
    formatChartNumber(Number.MIN_VALUE, undefined, {
      step: Number.MIN_VALUE,
    }),
  ).toBe("5e-324");
});

test("#4095 leaves regular ticks and explicit formats intact", () => {
  expect(formatChartNumber(200, undefined, { step: 100 })).toBe("200");
  expect(formatChartNumber(0.25, "General", { step: 0.25 })).toBe("0.25");
  expect(formatChartNumber(1e-7, "0.00", { step: 1e-7 })).toBe("0.00");
  expect(formatChartNumber(1e-7, "0.00E+00", { step: 1e-7 })).toBe("1.00E-07");
  expect(formatChartNumber(1, "yyyy-mm-dd", { step: 1e-7, date1904: true })).toBe("1904-01-02");
});
