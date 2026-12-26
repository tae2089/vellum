import { describe, expect, it } from "vitest";
import {
  applyHeadersFootersAndBates,
  type BatesNumberDuplicate,
  type BatesNumberPlan,
  type BatesStampOptions,
  createPdfFromMarkdown,
  findDuplicateBatesNumbers,
  formatBatesNumber,
  VellumError,
} from "../src/index.js";

function location(documentNumber: number, pageNumber: number) {
  return { documentNumber, pageNumber };
}

function pairedLabel(label: string): BatesNumberDuplicate {
  return { label, locations: [location(1, 1), location(2, 1)] };
}

describe("Bates numbering plans (#1115)", () => {
  it("accepts empty batches, zero pages and contiguous ranges without overlap", () => {
    expect(findDuplicateBatesNumbers([])).toStrictEqual([]);
    const plans = [
      { pageCount: 2, options: { prefix: "EX-", startNumber: 98 } },
      { pageCount: 0, options: { prefix: "EX-", startNumber: 99 } },
      { pageCount: 3, options: { prefix: "EX-", startNumber: 100 } },
    ] as const satisfies readonly BatesNumberPlan[];
    expect(findDuplicateBatesNumbers(plans)).toStrictEqual([]);
  });

  it("orders duplicates by first appearance and reports every one-based source location", () => {
    const plans = [
      { pageCount: 3, options: { startNumber: 9, digits: 1 } },
      { pageCount: 0 },
      { pageCount: 3, options: { startNumber: 10, digits: 1 } },
      { pageCount: 1, options: { headerLeft: "Summary" } },
      { pageCount: 2, options: { startNumber: 9, digits: 1 } },
    ] as const;
    const original = structuredClone(plans);
    // 10 and 11 repeat before 9 does, but 9 appeared on the very first page.
    expect(findDuplicateBatesNumbers(plans)).toStrictEqual([
      { label: "9", locations: [location(1, 1), location(5, 1)] },
      { label: "10", locations: [location(1, 2), location(3, 1), location(5, 2)] },
      { label: "11", locations: [location(1, 3), location(3, 2)] },
    ]);
    expect(plans).toStrictEqual(original);
  });

  it("retains repeated zero labels within a single document when the start is negative", () => {
    const options = { startNumber: -1.5, digits: 3, prefix: "가-", suffix: "-A" };
    expect(findDuplicateBatesNumbers([{ pageCount: 4, options }])).toStrictEqual([
      { label: "가-000-A", locations: [location(1, 1), location(1, 2), location(1, 3)] },
    ]);
  });

  it("compares the final label across different prefixes, suffixes, digits and numbers", () => {
    const plans = [
      { pageCount: 1, options: { prefix: "A", startNumber: 12, digits: 2 } },
      { pageCount: 1, options: { prefix: "A1", startNumber: 2, digits: 1 } },
      { pageCount: 1, options: { prefix: "A", startNumber: 1, digits: 1, suffix: "2" } },
      { pageCount: 1, options: { prefix: "a", startNumber: 12, digits: 2 } },
      { pageCount: 1, options: { prefix: "A", startNumber: 12, digits: 3 } },
      { pageCount: 1, options: { prefix: "A", startNumber: 12, digits: 2, suffix: " " } },
    ];
    expect(findDuplicateBatesNumbers(plans)).toStrictEqual([
      { label: "A12", locations: [location(1, 1), location(2, 1), location(3, 1)] },
    ]);
  });

  it("does not merge distinct Unicode labels rendered with the same fallback glyph", () => {
    expect(
      findDuplicateBatesNumbers([
        { pageCount: 2, options: { prefix: "갑-" } },
        { pageCount: 2, options: { prefix: "을-" } },
        { pageCount: 2, options: { prefix: "?-" } },
      ]),
    ).toStrictEqual([]);
  });

  it("does not number a document solely for presentation options or ordinary templates", () => {
    const inactive: BatesNumberPlan[] = [
      { pageCount: 1 },
      { pageCount: 1, options: {} },
      { pageCount: 1, options: { prefix: "", suffix: "", footerCenter: "" } },
      { pageCount: 1, options: { headerLeft: "Example", footerRight: "{page} / {total}" } },
      { pageCount: 1, options: { headerCenter: "{BATES}", fontSize: 10, position: "top-left" } },
    ];
    const bytes = createPdfFromMarkdown("# Sample");
    for (const { options } of inactive) {
      expect(applyHeadersFootersAndBates(bytes, options).batesLabels).toEqual([]);
    }
    const numbered = { pageCount: 1, options: { startNumber: 1 } };
    expect(findDuplicateBatesNumbers([...inactive, numbered])).toStrictEqual([]);
  });

  it.each([
    "headerLeft",
    "headerCenter",
    "headerRight",
    "footerLeft",
    "footerCenter",
    "footerRight",
  ] as const)("enables numbering from %s and counts each page once", (slot) => {
    const options: BatesStampOptions = { [slot]: "Ref {bates} / {bates}" };
    const plan = { pageCount: 1, options };
    expect(findDuplicateBatesNumbers([plan, plan])).toStrictEqual([pairedLabel("000001")]);
  });

  const formats: { options: BatesStampOptions; label: string }[] = [
    { options: { startNumber: 0 }, label: "000000" },
    { options: { digits: 0 }, label: "1" },
    { options: { digits: 17 }, label: "0000000000000001" },
    { options: { digits: 3.9, startNumber: 7.9 }, label: "007" },
    { options: { digits: 1, startNumber: 100 }, label: "100" },
    { options: { prefix: "문서-$&" }, label: "문서-$&000001" },
    { options: { suffix: "-A" }, label: "000001-A" },
  ];
  it.each(formats)(
    "matches the formatter and the stamp result for $label",
    ({ options, label }) => {
      const bytes = createPdfFromMarkdown("# Sample");
      expect(formatBatesNumber(0, options)).toBe(label);
      expect(applyHeadersFootersAndBates(bytes, options).batesLabels).toEqual([label]);
      const plan = { pageCount: 1, options };
      expect(findDuplicateBatesNumbers([plan, plan])).toStrictEqual([pairedLabel(label)]);
    },
  );

  it("includes page 10,000 and applies the page limit per document", () => {
    const first = { pageCount: 10_000, options: { startNumber: 1 } };
    const next = { pageCount: 1, options: { startNumber: 10_000 } };
    expect(findDuplicateBatesNumbers([first, next])).toStrictEqual([
      { label: "010000", locations: [location(1, 10_000), location(2, 1)] },
    ]);
    expect(() => findDuplicateBatesNumbers([next, { ...first, pageCount: 10_001 }])).toThrowError(
      expect.objectContaining({
        code: "PAGE_OPERATION_FAILED",
        details: { documentNumber: 2, limit: 10_000 },
      }),
    );
  });

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid page count %s even for unnumbered documents",
    (pageCount) => {
      const check = () => findDuplicateBatesNumbers([{ pageCount: 1 }, { pageCount }]);
      expect(check).toThrowError(VellumError);
      expect(check).toThrowError(expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }));
    },
  );
});
