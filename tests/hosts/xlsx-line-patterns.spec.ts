import { expect, test } from "@playwright/test";
import { captureSheet, openStyledSheet } from "./xlsx-style-fixture";

test("XLSX compound and hairline borders use six distinct broken strokes #2398", async ({
  page: p,
}, info) => {
  const names = [
    "dashDot",
    "dashDotDot",
    "mediumDashDot",
    "mediumDashDotDot",
    "slantDashDot",
    "hair",
  ];
  const borders = names
    .map((name) => `<border><bottom style="${name}"><color rgb="FFFF0000"/></bottom></border>`)
    .join("");
  const formats = names.map((_, i) => `<xf borderId="${i}"/>`).join("");
  const rows = names
    .map(
      (name, i) =>
        `<row r="${i + 1}" ht="28"><c r="A${i + 1}" t="inlineStr" s="${i}"><is><t>${name}</t></is></c></row>`,
    )
    .join("");
  const canvas = await openStyledSheet(
    p,
    `<borders>${borders}</borders><cellXfs>${formats}</cellXfs>`,
    `<sheetViews><sheetView showGridLines="0"/></sheetViews><cols><col min="1" max="1" width="39"/></cols><sheetData>${rows}</sheetData>`,
  );
  await captureSheet(p, info, 2398);
  const patterns = await canvas.evaluate((c: HTMLCanvasElement) => {
    const { width: w, height: h } = c;
    const ctx = c.getContext("2d");
    if (!ctx) return [];
    const { data } = ctx.getImageData(0, 0, w, h);
    const rows: number[][] = [];
    let active = false;
    for (let y = 0; y < h; y++) {
      const line = Array.from({ length: w }, (_, x) => {
        const i = 4 * (y * w + x);
        return Math.max(0, data[i] - data[i + 1]);
      });
      if (line.filter((v) => v > 20).length < 20) {
        active = false;
        continue;
      }
      if (!active) rows.push(Array(w).fill(0));
      active = true;
      for (let x = 0; x < w; x++) rows[rows.length - 1][x] += line[x];
    }
    return rows.map((row) => row.map((v) => (v > 20 ? String(Math.round(v / 40)) : "-")).join(""));
  });
  expect(patterns).toHaveLength(names.length);
  for (const pattern of patterns)
    expect(pattern.split(/-+/).filter(Boolean).length).toBeGreaterThan(10);
  expect(new Set(patterns).size).toBe(names.length);
});
