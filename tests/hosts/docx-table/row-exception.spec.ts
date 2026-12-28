import { expect, test } from "@playwright/test";
import { captureTable, cell, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";
import { fillRows } from "./fill-rows";

const edges = (names: string[], val: string, color: string) =>
  names.map((n) => `<w:${n} w:val="${val}" w:sz="18" w:color="${color}"/>`).join("");

test("DOCX row exception borders show on that row only #2762", async ({ page: p }, info) => {
  const borders = edges(
    ["top", "left", "bottom", "right", "insideH", "insideV"],
    "single",
    "0000FF",
  );
  const exception = `<w:tblPrEx><w:tblBorders>${edges(["top", "bottom"], "double", "FF0000")}${edges(["left", "right", "insideV"], "nil", "auto")}</w:tblBorders></w:tblPrEx>`;
  const row = (ex = "") =>
    `<w:tr>${ex}<w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr>${cell("")}${cell("")}</w:tr>`;
  const canvas = await openDocx(
    p,
    table(row() + row(exception) + row(), `<w:tblBorders>${borders}</w:tblBorders>`),
  );
  await captureTable(p, info, 2762);
  // Down the middle of a column: blue top, the two double red edges of row two, blue bottom.
  expect(await fillRows(canvas, 130)).toEqual(["blue", "red", "red", "red", "red", "blue"]);
  // The centre line x=204 is painted beside rows one and three only.
  const painted = await canvas.evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx) throw Error("No canvas");
    const scale = c.width / 595;
    return [69, 99, 129].map((y) => {
      const px = ctx.getImageData(
        Math.round(202 * scale),
        Math.round(y * scale),
        Math.round(5 * scale),
        1,
      ).data;
      return Array.from({ length: px.length / 4 }, (_, i) => px[i * 4]).some((red) => red < 200);
    });
  });
  expect(painted).toEqual([true, false, true]);
});
