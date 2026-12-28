import { describe, expect, it } from "vitest";
import { formatPptxAutoNumber } from "../../src/adapters/pptx/pptx-autonum.js";
import { parsePptxParagraph } from "../../src/adapters/pptx/pptx-text-parse.js";

const parse = (type: string, startAt = 2) =>
  parsePptxParagraph(
    `<a:p><a:pPr><a:buAutoNum type="${type}" startAt="${startAt}"/></a:pPr><a:r><a:t>x</a:t></a:r></a:p>`,
    new Map(),
    1,
    new Map(),
  );

describe("PPTX auto-number scripts #2814", () => {
  it.each([
    ["ea1ChsPeriod", "二."],
    ["ea1ChtPlain", "二"],
    ["ea1JpnKorPeriod", "二."],
    ["ea1JpnChsDbPeriod", "二．"],
    ["thaiAlphaPeriod", "ข."],
    ["thaiNumPeriod", "๒."],
    ["thaiNumParenBoth", "(๒)"],
    ["hindiNumPeriod", "२."],
    ["hebrew2Minus", "ב-"],
    ["arabicDbPeriod", "２．"],
    ["arabicDbPlain", "２"],
  ])("formats %s without a warning", (type, marker) => {
    const paragraph = parse(type);
    expect(paragraph?.listMarker).toBe(marker);
    expect(paragraph?.warning).toBeUndefined();
  });

  it("continues past the end of each set", () => {
    expect(formatPptxAutoNumber(10, "ea1ChsPlain")).toBe("十");
    expect(formatPptxAutoNumber(21, "ea1ChsPlain")).toBe("二十一");
    expect(formatPptxAutoNumber(105, "ea1ChsPlain")).toBe("一百零五");
    expect(formatPptxAutoNumber(10_000, "ea1ChsPlain")).toBe("10000");
    expect(formatPptxAutoNumber(42, "thaiAlphaPeriod")).toBe("กก.");
    expect(formatPptxAutoNumber(23, "hebrew2Minus")).toBe("תא-");
  });

  it("warns for a format it cannot draw, without quoting the document", () => {
    for (const type of ["hindiAlphaPeriod", "arabic1Minus", "madeUp"]) {
      const paragraph = parse(type);
      expect(paragraph?.listMarker).toMatch(/^2[.-]$/);
      expect(paragraph?.warning).toBe(
        "Some PPTX list number formats are not supported and are shown as Arabic numbers.",
      );
    }
  });
});
