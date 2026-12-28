import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, paragraph, table } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2901 DOCX columns with a table inside are balanced", async ({ page: p }, info) => {
  const words = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, i) => paragraph(`w${from + i}`)).join("");
  await openTable(
    p,
    `${words(0, 2)}${table(`<w:tr>${cell("head")}</w:tr><w:tr>${cell("body")}</w:tr>`, "", [3000])}${words(2, 8)}<w:sectPr><w:cols w:num="2"/></w:sectPr>`,
  );
  const found = await spans(p);
  const right = found.filter((s) => s.x > 250);
  expect(right.length).toBeGreaterThan(3);
  expect(Math.min(...right.map((s) => s.y))).toBeLessThan(80);
  await captureTable(p, info, 2901);
});
