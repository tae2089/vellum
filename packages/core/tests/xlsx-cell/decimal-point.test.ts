import { describe, expect, it } from "vitest";
import { formatXlsxNumber } from "../../src/adapters/xlsx/xlsx-format.js";

const format = (value: number, code: string) =>
  formatXlsxNumber(String(value), 164, new Map([[164, code]]));

describe("#2844 a literal decimal point", () => {
  it("stays when the optional digits after it are empty", () => {
    expect(format(1, "0.###")).toBe("1.");
    expect(format(0, "0.###")).toBe("0.");
    expect(format(0, "#.##")).toBe(".");
    expect(format(-12, "#,##0.##")).toBe("-12.");
    expect(format(0.5, "0.##%")).toBe("50.%");
  });
  it("leaves filled digits and point-free formats alone", () => {
    expect(format(1.5, "0.###")).toBe("1.5");
    expect(format(2, "0.00")).toBe("2.00");
    expect(format(2, "#,##0")).toBe("2");
    expect(format(2, "0.")).toBe("2.");
  });
});
