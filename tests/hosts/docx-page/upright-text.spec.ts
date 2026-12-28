import { expect, test } from "@playwright/test";
import { captureTable, openTable, table } from "../docx-table-fixture";

test("#2821 DOCX vertical cells keep East Asian characters upright", async ({ page: p }, info) => {
  const cell = `<w:tc><w:tcPr><w:textDirection w:val="tbRl"/></w:tcPr><w:p><w:r><w:rPr><w:sz w:val="96"/></w:rPr><w:t>一</w:t></w:r></w:p></w:tc>`;
  const canvas = await openTable(
    p,
    table(`<w:tr><w:trPr><w:trHeight w:val="2000"/></w:trPr>${cell}</w:tr>`, "", [3000]),
  );
  // The box of the dark ink inside the cell: the single stroke stays horizontal.
  const ink = await canvas.evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < data.length; i += 4)
      if ((data[i] ?? 255) < 80) {
        xs.push((i / 4) % c.width);
        ys.push(Math.floor(i / 4 / c.width));
      }
    return {
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    };
  });
  expect(ink.width).toBeGreaterThan(ink.height * 3);
  await captureTable(p, info, 2821);
});
