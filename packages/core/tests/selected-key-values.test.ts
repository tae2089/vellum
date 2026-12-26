import { describe, expect, it } from "vitest";
import {
  extractStructuredData,
  type KeyValueSelection,
  type StructuredDataResult,
  selectedKeyValuesToJson,
  structuredDataToJson,
} from "../src/index.js";

function extractSample() {
  return extractStructuredData([
    { pageIndex: 0, text: "품목：연필", x: 20, y: 20, width: 80, height: 12 },
    { pageIndex: 0, text: "Code: A", x: 20, y: 40, width: 80, height: 12 },
    { pageIndex: 1, text: "품목: 공책", x: 20, y: 20, width: 80, height: 12 },
    { pageIndex: 1, text: "Code: B", x: 20, y: 40, width: 80, height: 12 },
  ]);
}

function selected(result: StructuredDataResult, selection: readonly KeyValueSelection[]) {
  return JSON.parse(selectedKeyValuesToJson(result, selection));
}

describe("selectedKeyValuesToJson (#1232)", () => {
  it("exports an empty array without a matching selection", () => {
    const result = extractSample();
    expect(selected(result, [])).toStrictEqual([]);
    expect(selected(result, [{ key: "Missing", pageIndex: "all" }])).toStrictEqual([]);
    expect(selected(result, [{ key: "품목", pageIndex: 2 }])).toStrictEqual([]);
    expect(selected({ tables: [], keyValues: [] }, [{ key: "Code", pageIndex: 0 }])).toStrictEqual(
      [],
    );
  });

  it("selects each key on a zero-based page or explicitly on all pages", () => {
    const selection = [
      { key: "Code", pageIndex: 1 },
      { key: "품목", pageIndex: "all" },
    ] as const satisfies readonly KeyValueSelection[];
    const result = extractSample();
    expect(selected(result, selection)).toStrictEqual([
      { pageIndex: 0, key: "품목", value: "연필" },
      { pageIndex: 1, key: "품목", value: "공책" },
      { pageIndex: 1, key: "Code", value: "B" },
    ]);
    expect(selected(result, [{ key: "Code", pageIndex: 0 }])).toStrictEqual([
      { pageIndex: 0, key: "Code", value: "A" },
    ]);
  });

  it("matches the exact key, including case and whitespace", () => {
    const result = {
      tables: [],
      keyValues: ["Code", "code", "Code ", " Code", "Code name", "Code.1"].map((key) => ({
        pageIndex: 0,
        key,
        value: "A",
      })),
    };
    for (const key of ["Code", " Code", "Code.1"]) {
      expect(selected(result, [{ key, pageIndex: "all" }])).toStrictEqual([
        { pageIndex: 0, key, value: "A" },
      ]);
    }
  });

  it("keeps input order and duplicate rows without multiplying overlapping selections", () => {
    const repeat = { pageIndex: 2, key: "품목", value: "연필" };
    const another = { pageIndex: 0, key: "Code", value: "A" };
    const result = {
      tables: [],
      keyValues: [repeat, another, { ...repeat }, { ...repeat, value: "자" }, repeat],
    };
    const selection = [
      { key: "Code", pageIndex: 0 },
      { key: "품목", pageIndex: 2 },
      { key: "품목", pageIndex: "all" },
      { key: "Code", pageIndex: 0 },
      { key: "품목", pageIndex: "all" },
    ] as const;
    expect(selected(result, selection)).toStrictEqual([
      repeat,
      another,
      repeat,
      { ...repeat, value: "자" },
      repeat,
    ]);
  });

  it("ignores invalid page numbers in both rules and rows, including for all pages", () => {
    const invalid = [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1];
    const valid = { pageIndex: 0, key: "Code", value: "A" };
    const result = {
      tables: [],
      keyValues: [valid, ...invalid.map((pageIndex) => ({ ...valid, pageIndex }))],
    };
    const rules = invalid.map((pageIndex) => ({ key: valid.key, pageIndex }));
    expect(selected(result, rules)).toStrictEqual([]);
    expect(selected(result, [...rules, { key: valid.key, pageIndex: "all" }])).toStrictEqual([
      valid,
    ]);
  });

  it("does not infer all pages or coerce page numbers from untyped host settings", () => {
    const rules = [{ key: "Code" }, { key: "품목", pageIndex: "0" }];
    expect(selected(extractSample(), rules as unknown as KeyValueSelection[])).toStrictEqual([]);
  });

  it("exports only three fields and leaves the complete result and selection unchanged", () => {
    const row = { pageIndex: 0, key: "품목", value: '  "연필"\n세트  ' };
    const result = {
      keyValues: [
        { ...row, confidence: 0.9, label: "extra column" },
        { pageIndex: 1, key: "품목", value: "공책" },
      ],
      tables: [{ pageIndex: 0, headers: ["품목", "수량"], rows: [["자", "2"]] }],
      ungroupedRows: [{ pageIndex: 0, text: "품목 분류" }],
      source: "example",
    };
    const selection = [{ key: "품목", pageIndex: 0 }] as const;
    const original = structuredClone({ result, selection });
    const full = structuredDataToJson(result);
    expect(JSON.parse(full)).toStrictEqual(original.result);
    expect(selected(result, selection)).toStrictEqual([row]);
    expect({ result, selection }).toStrictEqual(original);
    expect(structuredDataToJson(result)).toBe(full);
  });
});
