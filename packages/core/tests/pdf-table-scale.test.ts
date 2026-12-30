import { expect, it } from "vitest";
import { extractStructuredData, type TextSpanBox } from "../src/pdf-data-extract.js";

function row(y: number, labels: readonly string[], x = 0): TextSpanBox[] {
  return labels.map((text, index) => ({
    pageIndex: 0,
    text,
    x: x + index * 100,
    y,
    width: 20,
    height: 10,
  }));
}

const table = [...row(0, ["ID", "Name"]), ...row(18, ["01", "Kim"]), ...row(36, ["02", "Lee"])];

function scaled(spans: readonly TextSpanBox[], factor: number): TextSpanBox[] {
  return spans.map((s) => ({
    ...s,
    x: s.x * factor,
    y: s.y * factor,
    width: s.width * factor,
    height: s.height * factor,
  }));
}

it.each([1, 0.25, 0.025, 4])("preserves the table at scale %s", (factor) => {
  expect(extractStructuredData(scaled(table, factor)).tables).toEqual([
    {
      pageIndex: 0,
      headers: ["ID", "Name"],
      rows: [
        ["01", "Kim"],
        ["02", "Lee"],
      ],
    },
  ]);
});

it.each([1, 0.25])("uses the overlapping boxes of mixed-size fonts at scale %s", (factor) => {
  const [id, name] = row(0, ["ID", "Name"]);
  if (!id || !name) throw new Error("Missing headers");
  const spans = [
    { ...id, height: 20 },
    { ...name, y: 12, height: 8 },
    ...row(24, ["01", "Kim"]),
    ...row(42, ["02", "Lee"]),
  ];
  expect(extractStructuredData(scaled(spans, factor)).tables).toEqual([
    {
      pageIndex: 0,
      headers: ["ID", "Name"],
      rows: [
        ["01", "Kim"],
        ["02", "Lee"],
      ],
    },
  ]);
});

it.each([1, 0.25])(
  "keeps word fragments together without joining neighboring columns at scale %s",
  (factor) => {
    const fragments = [
      ...row(0, ["First", "ID"]),
      { pageIndex: 0, text: "Name", x: 24, y: 0, width: 20, height: 10 },
      ...row(40, ["Kim", "01"]),
      { pageIndex: 0, text: "Lee", x: 24, y: 40, width: 20, height: 10 },
    ];
    expect(extractStructuredData(scaled(fragments, factor)).tables).toEqual([
      { pageIndex: 0, headers: ["First Name", "ID"], rows: [["Kim Lee", "01"]] },
    ]);
  },
);

it.each([1, 0.25])("uses local sizes when matching columns across rows at scale %s", (factor) => {
  const spans = [
    ...row(0, ["ID", "Name"]),
    ...row(40, ["01", "Kim"]),
    ...row(80, ["Ref", "Team"], 45),
    ...row(120, ["A01", "Docs"], 45),
  ];
  expect(extractStructuredData(scaled(spans, factor)).tables).toEqual([
    { pageIndex: 0, headers: ["ID", "Name"], rows: [["01", "Kim"]] },
    { pageIndex: 0, headers: ["Ref", "Team"], rows: [["A01", "Docs"]] },
  ]);
});

it("preserves explicit row and column tolerances in the caller's coordinate units", () => {
  const quarter = scaled(table, 0.25);
  expect(extractStructuredData(quarter, { rowTolerance: 6 }).tables).toEqual([
    { pageIndex: 0, headers: ["ID 01", "Name Kim"], rows: [["02", "Lee"]] },
  ]);
  expect(extractStructuredData(quarter, { colGapThreshold: 25 }).ungroupedRows).toEqual([
    { pageIndex: 0, text: "ID Name" },
    { pageIndex: 0, text: "01 Kim" },
    { pageIndex: 0, text: "02 Lee" },
  ]);
  expect(extractStructuredData(quarter, { rowTolerance: 0, colGapThreshold: 0 }).tables).toEqual([
    {
      pageIndex: 0,
      headers: ["ID", "Name"],
      rows: [
        ["01", "Kim"],
        ["02", "Lee"],
      ],
    },
  ]);
});
