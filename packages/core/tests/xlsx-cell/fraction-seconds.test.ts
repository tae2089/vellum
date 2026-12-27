import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../../src/adapters/xlsx/xlsx-format.js";

const format = (value: number, code: string) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]));
const seconds = (value: number) => value / 86_400;

describe("#2838 fractional seconds", () => {
  it("rounds to the digits of the format and carries over", () => {
    expect(format(0.00012, "ss.00")).toBe("10.37");
    expect(format(seconds(59.97), "h:mm:ss.0")).toBe("0:01:00.0");
    expect(format(seconds(0.999), "h:mm:ss.0")).toBe("0:00:01.0");
    expect(formatXlsxNumber(String(seconds(59.97)), 47, new Map())).toBe("01:00.0");
    expect(format(seconds(1.2344), "ss.000")).toBe("01.234");
    expect(format(45000 + seconds(86_399.996), "yyyy-mm-dd hh:mm:ss.00")).toBe(
      "2023-03-16 00:00:00.00",
    );
  });
  it("rounds whole seconds the same way, and still truncates coarser times", () => {
    expect(format(seconds(59.7), "h:mm:ss")).toBe("0:01:00");
    expect(format(seconds(59.7), "h:mm")).toBe("0:00");
  });
});
