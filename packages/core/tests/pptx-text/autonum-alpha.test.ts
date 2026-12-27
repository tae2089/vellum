import { describe, expect, it } from "vitest";
import { formatPptxAutoNumber } from "../../src/adapters/pptx/pptx-autonum.js";

describe("PPTX letter numbering past z #2811", () => {
  it("repeats the letter instead of restarting", () => {
    const lower = [26, 27, 28, 52, 53].map((n) => formatPptxAutoNumber(n, "alphaLcPeriod"));
    expect(lower).toEqual(["z.", "aa.", "bb.", "zz.", "aaa."]);
    expect(formatPptxAutoNumber(27, "alphaUcParenR")).toBe("AA)");
  });

  it("bounds the marker for a huge start value", () => {
    expect(formatPptxAutoNumber(32_767, "alphaLcPeriod").length).toBeLessThanOrEqual(129);
  });
});
