import { expect, test } from "@playwright/test";
import { openTable, table } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX paragraph borders reserve their gaps inside table cells #3363", async ({ page }) => {
  const row = (label: string, space: number) =>
    `<w:tr><w:tc><w:p><w:pPr><w:spacing w:after="180"/><w:pBdr><w:top w:val="single" w:sz="16" w:space="${space}" w:color="C00000"/><w:bottom w:val="single" w:sz="16" w:space="${space}" w:color="C00000"/></w:pBdr></w:pPr><w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:t>${label}</w:t></w:r></w:p></w:tc></w:tr>`;
  await recordTextPaint(page);
  const canvas = await openTable(
    page,
    table(row("No gap", 0) + row("Visible gap", 14), "", [4600]),
  );
  const paint = await readTextPaint(page);
  expect(paint.find(({ text }) => text === "No gap")).toBeDefined();
  expect(paint.find(({ text }) => text === "Visible gap")).toBeDefined();
  const bands = await canvas.evaluate((value) => {
    const canvas = value as HTMLCanvasElement;
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const starts: number[] = [];
    let inBand = false;
    for (let y = 0; y < height; y++) {
      let red = 0;
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if (data[i] >= 150 && data[i + 1] < 55 && data[i + 2] < 55) red++;
      }
      const band = red > 20;
      if (band && !inBand) starts.push((y * 595) / width);
      inBand = band;
    }
    return starts;
  });
  expect(bands).toHaveLength(4);
  const base = (bands[1] ?? 0) - (bands[0] ?? 0);
  const padded = (bands[3] ?? 0) - (bands[2] ?? 0);
  expect(padded - base).toBeGreaterThan(22);
});
