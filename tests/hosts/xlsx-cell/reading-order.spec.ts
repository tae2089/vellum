import { expect, type Page, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "../xlsx-style-fixture";

async function draw(p: Page, order: number, text: string) {
  const canvas = await openStyledSheet(
    p,
    `<cellXfs><xf/><xf><alignment horizontal="right" readingOrder="${order}"/></xf></cellXfs>`,
    `<cols><col min="1" max="1" width="24" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData>`,
  );
  return canvas.evaluate((c: HTMLCanvasElement) => {
    const { width, height } = c;
    const data = c.getContext("2d")?.getImageData(0, 0, width, height).data ?? [];
    const dark: number[] = [];
    for (let i = 0; i < data.length; i += 4)
      if ((data[i] ?? 255) + (data[i + 1] ?? 255) + (data[i + 2] ?? 255) < 300) dark.push(i);
    return dark;
  });
}

const difference = (a: number[], b: number[]) => {
  const inB = new Set(b);
  const shared = a.filter((i) => inB.has(i)).length;
  return a.length + b.length - 2 * shared;
};

test("#2941 readingOrder 2 lays a cell out from right to left", async ({ page: p }, info) => {
  // In a right-to-left paragraph the closing mark moves to the left end.
  const actual = await draw(p, 2, "RTL (abc)!");
  await captureSheet(p, info, 2941);
  // Browsers may place glyphs a fraction of a pixel apart, so compare the ink, not every byte.
  const mirrored = difference(actual, await draw(p, 1, "!RTL (abc)"));
  const unchanged = difference(actual, await draw(p, 1, "RTL (abc)!"));
  expect(unchanged).toBeGreaterThan(20);
  expect(mirrored).toBeLessThan(unchanged / 2);
});
