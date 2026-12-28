import { expect, test } from "@playwright/test";
import { captureTable } from "../docx-table-fixture";
import {
  definition,
  instance,
  item,
  openNumbering,
  readTextPaint,
  recordTextPaint,
} from "./paint-fixture";

test("DOCX list marker styling does not change the body text #2768", async ({ page }, info) => {
  const numbering =
    definition(
      1,
      `
    <w:lvl w:ilvl="0"><w:start w:val="9"/><w:lvlText w:val="%1."/><w:rPr><w:color w:val="C00000"/><w:b/><w:sz w:val="32"/></w:rPr></w:lvl>
    <w:lvl w:ilvl="1"><w:lvlText w:val="%2)"/><w:rPr><w:vanish/></w:rPr></w:lvl>
    <w:lvl w:ilvl="2"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:rPr><w:i/><w:u w:val="single"/></w:rPr></w:lvl>`,
    ) + instance(1);
  const magenta = item(1, 2, "Paragraph mark color").replace(
    "</w:pPr>",
    '<w:rPr><w:color w:val="FF00FF"/></w:rPr></w:pPr>',
  );
  await recordTextPaint(page);
  await openNumbering(
    page,
    numbering,
    item(1, 0, "Red bold marker") + item(1, 1, "Body without a marker") + magenta,
  );
  const paint = await readTextPaint(page);
  const red = paint.find(({ text }) => text === "9.");
  expect(red?.color.toLowerCase()).toBe("#c00000");
  expect(red?.font).toMatch(/(?:700|bold).*16px/);
  expect(paint.some(({ text }) => text === "1)")).toBe(false);
  expect(paint.some(({ text }) => text === "Body without a marker")).toBe(true);
  expect(paint.find(({ text }) => text === "•")?.color.toLowerCase()).toBe("#ff00ff");
  expect(paint.find(({ text }) => text === "Red bold marker")?.color.toLowerCase()).not.toBe(
    "#c00000",
  );
  await captureTable(page, info, 2768);
});
