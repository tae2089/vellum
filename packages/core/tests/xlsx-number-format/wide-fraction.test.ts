import { expect, it } from "vitest";
import { formatXlsxNumber } from "../../src/adapters/xlsx/xlsx-format.js";

it("formats wide variable denominators and preserves short and fixed formats #4235", () => {
  const custom = new Map([
    [164, "# ????/????"],
    [165, "# ??????/??????"],
    [166, "# ??/16"],
    [167, "# ?/???"],
    [168, `?/${"?".repeat(29)}`],
  ]);
  for (const [value, style, expected] of [
    [1 / 1001, 164, "1/1001"],
    [1 / 104_729, 165, "1/104729"],
    [Math.SQRT2 - 1, 164, "3363/8119"],
    [0.5, 167, "1/2"],
    [0.2, 166, "3/16"],
    [1 / 1_000_000_007, 168, "1/1000000007"],
  ] as const) {
    expect(formatXlsxNumber(String(value), style, custom), `value ${value}, style ${style}`).toBe(
      expected,
    );
  }
});
