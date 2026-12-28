import { expect, test } from "@playwright/test";
import { openDocx } from "./docx-open";
import { countColors } from "./pixels";

test("DOCX gradient text changes colour along the run #3720", async ({ page: p }) => {
  const stop = (pos: number, color: string) =>
    `<w14:gs w14:pos="${pos}"><w14:srgbClr w14:val="${color}"/></w14:gs>`;
  const canvas = await openDocx(
    p,
    `<w:p><w:r><w:rPr><w:sz w:val="96"/><w14:textFill xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:gradFill><w14:gsLst>${stop(0, "FF0000")}${stop(100000, "0000FF")}</w14:gsLst><w14:lin w14:ang="0"/></w14:gradFill></w14:textFill></w:rPr><w:t>MMMMMM</w:t></w:r></w:p>`,
  );
  const at = (x: number) => countColors(canvas, { x, y: 54, width: 30, height: 70 });
  // Red where the run starts, blue where it ends.
  await expect.poll(async () => (await at(56)).red).toBeGreaterThan(30);
  expect((await at(56)).blue).toBe(0);
  expect((await at(250)).blue).toBeGreaterThan(30);
});
