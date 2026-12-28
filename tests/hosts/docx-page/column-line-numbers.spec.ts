import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";

test("#2929 DOCX line numbers stay beside their column", async ({ page: p }, info) => {
  const body = Array.from({ length: 45 }, (_, i) => paragraph(`line${i}`)).join("");
  const canvas = await openTable(
    p,
    `${body}<w:sectPr><w:cols w:num="2" w:space="720"/><w:lnNumType w:countBy="1" w:restart="newPage"/></w:sectPr>`,
  );
  // Ink in the strip left of the second column, which starts at 315.5pt of 595pt.
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const x = (c.width * 290) / 595;
    const data = c.getContext("2d")?.getImageData(x, 0, (c.width * 22) / 595, c.height).data;
    let count = 0;
    for (let i = 0; data && i < data.length; i += 4) if (data[i] < 180) count++;
    return count;
  });
  expect(ink).toBeGreaterThan(50);
  await captureTable(p, info, 2929);
});
