import { expect, test } from "@playwright/test";
import { captureTable, openTable } from "../docx-table-fixture";
import { readTextPaint, recordTextPaint } from "./paint-fixture";

test("DOCX paints patterned paragraph and text border strokes #2820", async ({ page }, info) => {
  const styles = ["dotted", "dashed", "dotDash", "dotDotDash", "triple", "wave", "doubleWave"];
  const label = (style: string) => `Border style ${style}`;
  const row = (style: string) =>
    `<w:p><w:pPr><w:spacing w:after="300"/><w:pBdr><w:top w:val="${style}" w:sz="10" w:space="9" w:color="CC0000"/></w:pBdr></w:pPr><w:r><w:rPr><w:sz w:val="40"/><w:bdr w:val="${style}" w:sz="10" w:color="0000CC"/></w:rPr><w:t>${label(style)}</w:t></w:r></w:p>`;
  await recordTextPaint(page);
  const canvas = await openTable(page, styles.map(row).join(""));
  const paint = await readTextPaint(page);
  const points = styles.map((style) => {
    const point = paint.find(({ text }) => text === label(style));
    expect(point).toBeDefined();
    return { x: point?.x ?? 0, y: point?.y ?? 0 };
  });
  const signatures = await canvas.evaluate((element: HTMLCanvasElement, lines) => {
    const ctx = element.getContext("2d");
    return lines.map(({ x, y }) => {
      const width = 80;
      const height = 29;
      const data =
        ctx?.getImageData(Math.round(x + 8), Math.round(y - 35), width, height).data ?? [];
      return [0, 2].map((channel) => {
        const columns = Array.from({ length: width }, (_, x) =>
          Array.from({ length: height }, (_, y) => {
            const i = (y * width + x) * 4;
            return (data[i + channel] ?? 0) > (data[i + 1] ?? 255) + 95;
          }),
        );
        const starts = columns.map((rows) => rows.indexOf(true)).filter((start) => start >= 0);
        const bands = columns.map((rows) => rows.filter((ink, i) => ink && !rows[i - 1]).length);
        return {
          gaps: width - starts.length,
          variation: new Set(starts).size,
          bands: Math.max(...bands),
        };
      });
    });
  }, points);
  for (const pair of signatures.slice(0, 4))
    for (const value of pair) {
      expect(value.gaps).toBeGreaterThan(5);
      expect(value.gaps).toBeLessThan(75);
    }
  for (const value of signatures[4] ?? []) expect(value.bands).toBeGreaterThanOrEqual(3);
  for (const pair of signatures.slice(5))
    for (const value of pair) expect(value.variation).toBeGreaterThan(2);
  await captureTable(page, info, 2820);
});
