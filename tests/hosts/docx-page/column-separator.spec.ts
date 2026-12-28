import { expect, test } from "@playwright/test";
import { captureTable, openTable, paragraph } from "../docx-table-fixture";

test("#2899 DOCX draws the line between columns", async ({ page: p }, info) => {
  const body = Array.from({ length: 24 }, (_, i) => paragraph(`word${i}`)).join("");
  const canvas = await openTable(
    p,
    `${body}<w:sectPr><w:cols w:num="2" w:sep="1" w:space="720"/></w:sectPr>`,
  );
  // The share of the section's rows that hold ink in the few pixels around the page middle.
  const covered = await canvas.evaluate((c: HTMLCanvasElement) => {
    const top = Math.round((c.height * 60) / 842);
    const height = Math.round((c.height * 100) / 842);
    const left = Math.round(c.width / 2) - 2;
    const data = c.getContext("2d")?.getImageData(left, top, 4, height).data;
    let rows = 0;
    for (let y = 0; data && y < height; y++)
      if ([0, 1, 2, 3].some((x) => (data[(y * 4 + x) * 4] ?? 255) < 200)) rows++;
    return rows / height;
  });
  expect(covered).toBeGreaterThan(0.9);
  await captureTable(p, info, 2899);
});
