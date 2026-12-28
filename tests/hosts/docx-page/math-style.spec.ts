import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";

test("#2651 DOCX math keeps color, size and letter style", async ({ page: p }, info) => {
  const run = (text: string, mPr = "", wPr = "") =>
    `<m:r><m:rPr>${mPr}</m:rPr><w:rPr>${wPr}</w:rPr><m:t>${text}</m:t></m:r>`;
  const canvas = await openTable(
    p,
    `<w:p><m:oMath>${run("x=", "", '<w:color w:val="FF0000"/><w:sz w:val="48"/>')}${run("R", '<m:scr m:val="double-struck"/>')}</m:oMath></w:p>`,
  );
  await expect(p.locator('.page-slot[data-page="0"] .text-layer')).toContainText("x=ℝ");
  const red = await canvas.evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
    let count = 0;
    for (let i = 0; i < data.length; i += 4)
      if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 0) < 80) count++;
    return count;
  });
  expect(red).toBeGreaterThan(40);
  await captureTable(p, info, 2651);
});
