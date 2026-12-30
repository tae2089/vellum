import { expect, it } from "vitest";
import { extractStructuredData, type TextSpanBox } from "../src/pdf-data-extract.js";

function row(y: number, labels: readonly string[], pageIndex = 0): TextSpanBox[] {
  return labels.flatMap((text, col) =>
    text ? [{ pageIndex, text, x: col * 100, y, width: 20, height: 10 }] : [],
  );
}

const top = [...row(0, ["ID", "Name"]), ...row(18, ["01", "Kim"])];
const bottom = [...row(700, ["Qty", "Price"]), ...row(718, ["2", "500"])];
const expected = [
  { pageIndex: 0, headers: ["ID", "Name"], rows: [["01", "Kim"]] },
  { pageIndex: 0, headers: ["Qty", "Price"], rows: [["2", "500"]] },
];

it.each([0.25, 1, 2])(
  "splits aligned tables after a large vertical gap at scale %s #4156",
  (scale) => {
    const spans = [...bottom, ...top].map((span) => ({
      ...span,
      x: span.x * scale,
      y: span.y * scale,
      width: span.width * scale,
      height: span.height * scale,
    }));
    expect(extractStructuredData(spans)).toEqual({ tables: expected, keyValues: [] });
  },
);

it("keeps missing rows and sparse cells within an ordinarily spaced table #4156", () => {
  const spans = [
    ...row(0, ["ID", "Name", "Qty"]),
    ...row(18, ["01", "Kim", "2"]),
    ...row(54, ["02", "", "3"]),
    ...row(72, ["03", "Lee", "4"]),
  ];
  expect(extractStructuredData(spans).tables).toEqual([
    {
      pageIndex: 0,
      headers: ["ID", "Name", "Qty"],
      rows: [
        ["01", "Kim", "2"],
        ["02", "", "3"],
        ["03", "Lee", "4"],
      ],
    },
  ]);
  const airy = [...row(0, ["ID", "Name"]), ...row(55, ["01", "Kim"]), ...row(110, ["02", "Lee"])];
  expect(extractStructuredData(airy).tables[0]?.rows).toEqual([
    ["01", "Kim"],
    ["02", "Lee"],
  ]);
});

it("allows a custom blank-gap limit, including deliberately distant rows #4156", () => {
  const distant = [...top, ...row(700, ["02", "Lee"])];
  expect(extractStructuredData(distant).ungroupedRows).toEqual([{ pageIndex: 0, text: "02 Lee" }]);
  const merged = [
    {
      pageIndex: 0,
      headers: ["ID", "Name"],
      rows: [
        ["01", "Kim"],
        ["02", "Lee"],
      ],
    },
  ];
  expect(extractStructuredData(distant, { maxRowGap: 672 }).tables).toEqual(merged);
  expect(extractStructuredData(distant, { maxRowGap: Infinity }).tables).toEqual(merged);
  expect(extractStructuredData(distant, { maxRowGap: 671 }).tables).toEqual(expected.slice(0, 1));
});

it("does not infer an empty-corner header across a vertical table boundary #4156", () => {
  const header = row(0, ["", "Name", "Qty"]);
  const data = row(700, ["01", "Kim", "2"]);
  expect(extractStructuredData([...header, ...data])).toEqual({
    tables: [],
    keyValues: [],
    ungroupedRows: [
      { pageIndex: 0, text: "Name Qty" },
      { pageIndex: 0, text: "01 Kim 2" },
    ],
  });
  expect(extractStructuredData([...header, ...data], { maxRowGap: 690 }).tables).toEqual([
    { pageIndex: 0, headers: ["", "Name", "Qty"], rows: [["01", "Kim", "2"]] },
  ]);
});

it("rejects an invalid maximum gap #4156", () => {
  for (const maxRowGap of [-1, NaN]) {
    expect(() => extractStructuredData(top, { maxRowGap })).toThrow(
      expect.objectContaining({ code: "PAGE_OPERATION_FAILED" }),
    );
  }
});
