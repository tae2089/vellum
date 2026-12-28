import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import {
  customPivotWorkbook,
  pivotBodyWorkbook,
  pivotStyleWorkbook,
} from "./pivot-style-fixture.js";

test("worksheet pivot relationships apply theme-styled header and total without touching body #2495", async () => {
  const load = async (total: boolean) =>
    (await parseXlsxArchive(pivotStyleWorkbook(total), "pivot.xlsx")).sheets[0]?.cells;
  const cells = await load(true);
  expect(cells?.get("0:0")).toMatchObject({ fill: "#4472c4", bold: true, color: "#ffffff" });
  expect(cells?.get("3:0")).toMatchObject({
    bold: true,
    borders: { top: { style: "thin" }, bottom: { style: "medium" } },
  });
  expect(cells?.get("1:1")?.fill).toBeUndefined();
  expect((await load(false))?.get("3:0")?.bold).toBeFalsy();
});

test("pivot body stripes, subtotal items, and the grand total column use separate formats #2495", async () => {
  const { sheets } = await parseXlsxArchive(pivotBodyWorkbook(), "bands.xlsx");
  const cells = sheets[0]?.cells;
  expect(cells?.get("1:1")?.borders?.top).toMatchObject({ style: "thin" });
  expect(cells?.get("2:1")?.borders?.top).toBeUndefined();
  expect(cells?.get("3:1")).toMatchObject({ bold: true, fill: expect.stringMatching(/^#/) });
  expect(cells?.get("1:3")).toMatchObject({
    bold: true,
    borders: { left: { style: "thin" }, right: { style: "medium" } },
  });
  expect(cells?.get("5:1")?.borders?.bottom?.style).toBe("medium");
});

test("custom default pivot styles preserve stripe widths and subtotal differentials #2495", async () => {
  const { sheets } = await parseXlsxArchive(await customPivotWorkbook(), "custom.xlsx");
  const cells = sheets[0]?.cells;
  expect(cells?.get("1:1")?.fill).toBe("#a7dc92");
  expect(cells?.get("2:1")?.fill).toBe("#a7dc92");
  expect(cells?.get("3:1")).toMatchObject({ fill: "#8d4db1", bold: true });
});
