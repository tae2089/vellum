import { expect, test } from "vitest";
import { parseXlsxArchive } from "../../src/adapters/xlsx/xlsx-parser.js";
import { pivotStyleWorkbook } from "./pivot-style-fixture.js";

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
