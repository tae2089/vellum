import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "./xlsx-style-fixture";

test("ordinary and rich XLSX text render two distinct rules for double underlines #2399", async ({
  page: p,
}, info) => {
  const names = ["single", "double", "doubleAccounting"];
  const font = (name: string) => `<u val="${name}"/><color rgb="FFFF0000"/><sz val="20"/>`;
  const fonts = names.map((name) => `<font>${font(name)}</font>`).join("");
  const formats = names.map((_, i) => `<xf fontId="${i}"/>`).join("");
  const rows = names
    .map(
      (name, i) =>
        `<row r="${i + 1}" ht="34"><c r="A${i + 1}" t="inlineStr" s="${i}"><is><t>${name}</t></is></c><c r="B${i + 1}" t="inlineStr"><is><r><rPr>${font(name)}</rPr><t>Rich ${name}</t></r></is></c></row>`,
    )
    .join("");
  const canvas = await openStyledSheet(
    p,
    `<fonts>${fonts}</fonts><cellXfs>${formats}</cellXfs>`,
    `<cols><col min="1" max="2" width="38"/></cols><sheetData>${rows}</sheetData>`,
  );
  await captureSheet(p, info, 2399);
  const counts = await canvas.evaluate((c: HTMLCanvasElement) => {
    const { width: w, height: h } = c;
    const ctx = c.getContext("2d");
    if (!ctx) return [];
    const { data } = ctx.getImageData(0, 0, w, h);
    return [
      [42, 327],
      [327, 612],
    ].map(([left, right]) => {
      const bands: number[] = [];
      for (let y = 0; y < h; y++) {
        let run = 0;
        for (let x = Math.floor((left * w) / 842); x < Math.floor((right * w) / 842); x++) {
          const i = 4 * (y * w + x);
          run = data[i] - data[i + 1] > 55 ? run + 1 : 0;
          if (run > (40 * w) / 842) {
            bands.push(y);
            break;
          }
        }
      }
      return bands.filter((y, i) => i === 0 || y > bands[i - 1] + 1).length;
    });
  });
  expect(counts).toEqual([5, 5]);
});
