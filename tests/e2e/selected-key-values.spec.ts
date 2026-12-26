import path from "node:path";
import { expect, test } from "@playwright/test";
import type {
  KeyValueSelection,
  StructuredDataResult,
  TextSpanBox,
} from "../../packages/core/src/index.js";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;

function row(pageIndex: number, y: number, ...cells: string[]): TextSpanBox[] {
  return cells.map((text, i) => ({ pageIndex, text, x: 40 + 160 * i, y, width: 100, height: 12 }));
}

// The table and a standalone row repeat a selected key, but neither is a key-value pair.
const spans = [
  ...row(0, 40, "Code: A-01"),
  ...row(0, 60, "Code ref: R-02"),
  ...row(0, 80, "색상：남색"),
  ...row(0, 100, "code: lower"),
  ...row(0, 140, "Code", "수량"),
  ...row(0, 160, "TABLE-01", "24"),
  ...row(0, 200, "인쇄 안내"),
  ...row(1, 40, "Code:", "B-04"),
  ...row(1, 60, "색상：", '초록 "봄"'),
  ...row(1, 80, "Code: B-04"),
  ...row(1, 100, "Code: B-05"),
  ...row(2, 40, "Code: C-06"),
  ...row(2, 60, "색상: 주황"),
  ...row(2, 100, "Code"),
];

const expected: StructuredDataResult = {
  keyValues: [
    { pageIndex: 0, key: "Code", value: "A-01" },
    { pageIndex: 0, key: "Code ref", value: "R-02" },
    { pageIndex: 0, key: "색상", value: "남색" },
    { pageIndex: 0, key: "code", value: "lower" },
    { pageIndex: 1, key: "Code", value: "B-04" },
    { pageIndex: 1, key: "색상", value: '초록 "봄"' },
    { pageIndex: 1, key: "Code", value: "B-04" },
    { pageIndex: 1, key: "Code", value: "B-05" },
    { pageIndex: 2, key: "Code", value: "C-06" },
    { pageIndex: 2, key: "색상", value: "주황" },
  ],
  tables: [{ pageIndex: 0, headers: ["Code", "수량"], rows: [["TABLE-01", "24"]] }],
  ungroupedRows: [
    { pageIndex: 0, text: "인쇄 안내" },
    { pageIndex: 2, text: "Code" },
  ],
};

test("selected key-value JSON preserves exact matches, original order and duplicate rows (#1232)", async ({
  page,
}) => {
  await page.goto("/");
  const exports = await page.evaluate(
    async ({ apiUrl, spans }) => {
      const {
        extractStructuredData,
        selectedKeyValuesToJson,
        structuredDataToJson,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const result = extractStructuredData(spans);
      const before = structuredDataToJson(result);
      const select = (...selection: KeyValueSelection[]) =>
        selectedKeyValuesToJson(result, selection);
      const first = { key: "Code", pageIndex: 0 };
      const second = { key: "Code", pageIndex: 1 };
      const allCodes = { key: "Code", pageIndex: "all" } as const;
      const allColors = { key: "색상", pageIndex: "all" } as const;
      // A host can reorder and enrich rows. Only the three public fields belong in the export.
      const reordered = {
        ...result,
        keyValues: result.keyValues.map((row, sourceRow) => ({ ...row, sourceRow })).reverse(),
      };
      return {
        before,
        none: select(),
        unmatched: select({ key: "CODE", pageIndex: "all" }, { key: "수량", pageIndex: 0 }),
        invalid: select({ key: "Code", pageIndex: -1 }, { key: "Code", pageIndex: 1.5 }),
        first: select(first),
        repeated: select(second, second),
        allCodes: select(allCodes),
        combined: select(allColors, second, first, second),
        overlap: select(second, allCodes, allCodes, first),
        reordered: selectedKeyValuesToJson(reordered, [second, allCodes]),
        after: structuredDataToJson(result),
      };
    },
    { apiUrl, spans },
  );

  expect(JSON.parse(exports.before)).toEqual(expected);
  expect(exports.none).toBe("[]");
  expect(exports.unmatched).toBe("[]");
  expect(exports.invalid).toBe("[]");
  const rows = (...indices: number[]) => indices.map((i) => expected.keyValues[i]);
  expect(JSON.parse(exports.first)).toEqual(rows(0));
  expect(JSON.parse(exports.repeated)).toEqual(rows(4, 6, 7));
  expect(JSON.parse(exports.allCodes)).toEqual(rows(0, 4, 6, 7, 8));
  expect(JSON.parse(exports.combined)).toEqual(rows(0, 2, 4, 5, 6, 7, 9));
  expect(exports.overlap).toBe(exports.allCodes);
  expect(JSON.parse(exports.reordered)).toEqual(rows(8, 7, 6, 4, 0));
  expect(exports.after).toBe(exports.before);
});
