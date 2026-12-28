import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2874 three paragraphs with only a between border paint two red lines", async ({
  page,
}, info) => {
  const row = (text: string) =>
    `<w:p><w:pPr><w:pBdr><w:between w:val="single" w:sz="8" w:space="1" w:color="FF0000"/></w:pBdr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const canvas = await openTable(page, ["First", "Second", "Third"].map(row).join(""));
  const bands = await canvas.evaluate((element: HTMLCanvasElement) => {
    const data =
      element.getContext("2d")?.getImageData(Math.floor(element.width / 2), 0, 1, element.height)
        .data ?? [];
    let inside = false;
    let bands = 0;
    for (let i = 0; i < data.length; i += 4) {
      const ink = (data[i] ?? 0) > 180 && (data[i + 1] ?? 255) < 140;
      if (ink && !inside) bands++;
      inside = ink;
    }
    return bands;
  });
  expect(bands).toBe(2);
  await captureTable(page, info, 2874);
});
