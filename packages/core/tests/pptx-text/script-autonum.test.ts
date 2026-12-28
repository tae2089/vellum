import { describe, expect, it } from "vitest";
import { formatPptxAutoNumber, pptxAutoNumWarning } from "../../src/adapters/pptx/pptx-autonum.js";

describe("PPTX Hindi and Arabic letter numbering #3464", () => {
  it("writes each script's letters", () => {
    const second = (type: string) => formatPptxAutoNumber(2, type);
    expect(
      ["hindiAlphaPeriod", "hindiAlpha1Period", "arabic1Minus", "arabic2Minus"].map(second),
    ).toEqual(["आ.", "ख.", "ب-", "ب-"]);
    expect(formatPptxAutoNumber(3, "arabic1Minus")).toBe("ت-");
    expect(formatPptxAutoNumber(3, "arabic2Minus")).toBe("ج-");
    expect(pptxAutoNumWarning("hindiAlpha1Period")).toEqual({});
  });

  it("leaves the usual formats as they were", () => {
    expect(
      ["arabicPeriod", "arabicDbPlain", "hindiNumPeriod", "thaiAlphaPeriod", "hebrew2Minus"].map(
        (type) => formatPptxAutoNumber(2, type),
      ),
    ).toEqual(["2.", "２", "२.", "ข.", "ב-"]);
  });
});
