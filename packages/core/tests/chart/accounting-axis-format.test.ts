import { expect, test } from "vitest";
import { formatChartNumber } from "../../src/adapters/office-chart-format.js";

test("#2917 accounting signs use their section and underscore reserves blank space", () => {
  const fmt = "#,##0_);(#,##0)";
  expect(formatChartNumber(-5, fmt)).toBe("(5)");
  expect(formatChartNumber(4, fmt)).toBe("4 ");
  expect(formatChartNumber(-5, "0;−0")).toBe("−5");
  expect(formatChartNumber(-5, "0")).toBe("-5");
  expect(formatChartNumber(4, '0"_)"')).toBe("4_)");
});
