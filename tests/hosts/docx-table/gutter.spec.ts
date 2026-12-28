import { expect, test } from "@playwright/test";
import { captureTable, paragraph } from "../docx-table-fixture";
import { inkLines, openDocx } from "./docx-open";

test("DOCX gutter moves the body inward #2476", async ({ page: p }, info) => {
  const canvas = await openDocx(
    p,
    `${paragraph("HHHH")}<w:sectPr><w:pgMar w:left="1440" w:gutter="1440"/></w:sectPr>`,
  );
  await captureTable(p, info, 2476);
  const [line] = await inkLines(canvas);
  expect(Math.abs(line.left - 144)).toBeLessThan(3);
});
