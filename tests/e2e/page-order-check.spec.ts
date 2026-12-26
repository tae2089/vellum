import { expect, test } from "@playwright/test";
import { checkPageOrder, type PageObservation } from "./page-order-check";

const first = { marker: "source-1-page-1", width: 360, height: 240, rotation: 0 };
const second = { ...first, marker: "source-1-page-2" };
const third = { ...first, marker: "source-2-page-1", rotation: 90 };
const source = [first, second, third];

function compare(actual: PageObservation[], expected = source) {
  const rows = checkPageOrder(expected, actual);
  // Project before asserting, even on a regression that adds document fields.
  expect(rows.every((row) => Object.keys(row).sort().join() === "page,status")).toBe(true);
  return rows.map(({ page, status }) => ({ page, status }));
}

test("reopened pages match in the original order with unrotated sizes (#1168)", () => {
  expect(compare(source.map((page) => ({ ...page })))).toEqual([
    { page: 1, status: "match" },
    { page: 2, status: "match" },
    { page: 3, status: "match" },
  ]);
});

test("swapping equal-sized pages is an order error (#1168)", () => {
  expect(compare([second, first, third])).toEqual([
    { page: 1, status: "order" },
    { page: 2, status: "order" },
    { page: 3, status: "match" },
  ]);
});

test("a repeated page cannot conceal a missing page at the same total count (#1168)", () => {
  expect(compare([first, first, third])).toEqual([
    { page: 1, status: "match" },
    { page: 2, status: "duplicate" },
    { page: 3, status: "match" },
    { page: 2, status: "missing" },
  ]);
  // A later copy in its expected position still counts as a duplicate.
  expect(compare([second, second, third])).toEqual([
    { page: 1, status: "order" },
    { page: 2, status: "duplicate" },
    { page: 3, status: "match" },
    { page: 1, status: "missing" },
  ]);
});

test("a missing final page and an appended duplicate are distinct (#1168)", () => {
  expect(compare([first, second])).toEqual([
    { page: 1, status: "match" },
    { page: 2, status: "match" },
    { page: 3, status: "missing" },
  ]);
  expect(compare([...source, third])).toEqual([
    { page: 1, status: "match" },
    { page: 2, status: "match" },
    { page: 3, status: "match" },
    { page: 4, status: "duplicate" },
  ]);
});

test("foreign or empty observations cannot substitute for source pages (#1168)", () => {
  for (const marker of ["other-page", "", "  "]) {
    expect(compare([{ ...first, marker }], [first])).toEqual([
      { page: 1, status: "unexpected" },
      { page: 1, status: "missing" },
    ]);
  }
  expect(compare([], [first])).toEqual([{ page: 1, status: "missing" }]);
  expect(compare([first], [])).toEqual([{ page: 1, status: "unexpected" }]);
  expect(compare([], [])).toEqual([{ page: 1, status: "missing" }]);
});

test("each unrotated dimension and rotation must match exactly (#1168)", () => {
  expect(
    compare([
      { ...first, width: first.width + 1 },
      { ...second, height: second.height - 1 },
      { ...third, rotation: 270 },
    ]),
  ).toEqual([
    { page: 1, status: "geometry" },
    { page: 2, status: "geometry" },
    { page: 3, status: "geometry" },
  ]);
  for (const observation of [
    { ...third, width: third.height, height: third.width },
    { ...third, width: third.width + 0.01 },
  ]) {
    expect(compare([observation], [third])).toEqual([{ page: 1, status: "geometry" }]);
  }
});
