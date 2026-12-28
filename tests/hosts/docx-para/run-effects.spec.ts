import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("DOCX run shading shows the foreground pattern over the background #2560", async ({
  page,
}, info) => {
  const canvas = await openTable(
    page,
    '<w:p><w:r><w:rPr><w:sz w:val="48"/><w:shd w:val="pct25" w:color="FF0000" w:fill="FFFF00"/></w:rPr><w:t>Patterned red on yellow</w:t></w:r></w:p>',
  );
  const [red, yellow] = await canvas.evaluate((el) => {
    const ctx = (el as HTMLCanvasElement).getContext("2d");
    const { width, height } = el as HTMLCanvasElement;
    const data = ctx?.getImageData(0, 0, width, height).data ?? [];
    let red = 0;
    let yellow = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 245 || data[i + 2] > 10) continue;
      if (data[i + 1] < 15) red++;
      if (data[i + 1] > 245) yellow++;
    }
    return [red, yellow];
  });
  expect(yellow).toBeGreaterThan(100);
  expect(red).toBeGreaterThan(100);
  expect(red).toBeLessThan(yellow);
  await captureTable(page, info, 2560);
});
