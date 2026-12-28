import { expect, test } from "@playwright/test";
import { captureTable, cell, openTable, paragraph, table } from "../docx-table-fixture";
import { spans } from "./float-fixture";

test("#2901 DOCX columns balance below a table", async ({ page: p }, info) => {
  const words = ["a1", "b2", "c3", "d4", "e5", "f6", "g7", "h8"];
  const section = (props: string) => `<w:p><w:pPr><w:sectPr>${props}</w:sectPr></w:pPr></w:p>`;
  await openTable(
    p,
    `${table(`<w:tr>${cell("head")}</w:tr>`, "", [3000])}${section("")}${words.slice(0, 7).map(paragraph).join("")}<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/><w:cols w:num="2"/></w:sectPr></w:pPr><w:r><w:t>h8</w:t></w:r></w:p>${paragraph("tail")}<w:sectPr><w:type w:val="continuous"/></w:sectPr>`,
  );
  const found = await spans(p);
  expect(found.filter((s) => words.includes(s.text) && s.x > 250)).toHaveLength(4);
  await captureTable(p, info, 2901);
});
