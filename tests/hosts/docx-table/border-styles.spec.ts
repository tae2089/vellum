import { expect, test } from "@playwright/test";
import { captureTable, table } from "../docx-table-fixture";
import { openDocx } from "./docx-open";

test("DOCX table borders draw triple, compound and wavy lines #2807", async ({ page: p }, info) => {
  const row = (val: string) =>
    `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcBorders><w:top w:val="${val}" w:sz="32" w:color="FF0000"/><w:left w:val="nil"/><w:right w:val="nil"/><w:bottom w:val="nil"/></w:tcBorders></w:tcPr><w:p/></w:tc></w:tr>`;
  const styles = [
    "triple",
    "thinThickSmallGap",
    "wave",
    "dotDash",
    "doubleWave",
    "thinThickThinSmallGap",
  ];
  const canvas = await openDocx(p, table(styles.map(row).join(""), "", [6000]));
  await captureTable(p, info, 2807);
  // Red runs down a vertical line through each 30pt row's top border.
  const runs = (x: number) =>
    canvas.evaluate((c: HTMLCanvasElement, at: number) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw Error("No canvas");
      const scale = c.width / 595;
      const px = ctx.getImageData(Math.round(at * scale), 0, 1, c.height).data;
      const rows: number[][] = Array.from({ length: 6 }, () => []);
      for (let y = 0; y < c.height; y++) {
        if (px[y * 4] < 200 || px[y * 4 + 1] > 180) continue;
        const row = Math.floor((y / scale - 54 + 12) / 30);
        rows[row]?.push(y);
      }
      return rows.map((ys) => ys.filter((y, i) => i === 0 || y - ys[i - 1] > 1).length);
    }, x);
  expect((await runs(100))[0]).toBe(3);
  expect((await runs(100))[1]).toBe(2);
  // A wave crosses different rows of pixels at different places.
  const top = (x: number) =>
    canvas.evaluate((c: HTMLCanvasElement, at: number) => {
      const ctx = c.getContext("2d");
      if (!ctx) throw Error("No canvas");
      const scale = c.width / 595;
      const from = Math.round(104 * scale);
      const px = ctx.getImageData(Math.round(at * scale), from, 1, Math.round(20 * scale)).data;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] < 180) return i / 4;
      return -1;
    }, x);
  const heights = new Set<number>();
  for (let x = 100; x < 108; x++) heights.add(await top(x));
  expect(heights.size).toBeGreaterThan(2);
});
