import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { chartDocx, series } from "./docx-chart-fixture";

async function exporter() {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    build: {
      write: false,
      lib: {
        entry: resolve("tests/hosts/xlsx-cell/docx-export-entry.ts"),
        formats: ["iife"],
        name: "vellumExport",
      },
    },
  });
  const [{ output: chunks }] = [output].flat() as { output: { code?: string }[] }[];
  return chunks[0]?.code ?? "";
}

async function openExport(p: Page, bytes: number[]) {
  await p.goto("/");
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (b) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(b),
    bytes,
  );
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect(button(p, "Page 1")).toBeVisible();
}

/** For each row of pixels, how many are of the series colour (magenta). */
const rows = (p: Page) =>
  p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
      const found: number[] = Array.from({ length: c.height }, () => 0);
      for (let i = 0; i < data.length; i += 4)
        if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 255) < 90 && (data[i + 2] ?? 0) > 90)
          found[Math.floor(i / 4 / c.width)] = (found[Math.floor(i / 4 / c.width)] ?? 0) + 1;
      // Top and height of the page in points, to compare with the layout.
      return { found, unit: c.width / c.clientWidth };
    });

const axes = `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling></c:catAx>`;

test("#3472 an exported PDF keeps the order of horizontal bars", async ({ page: p }, info) => {
  const plot = `<c:barChart><c:barDir val="bar"/>${series([30, 20, 10], "FF0080", ["a", "b", "c"])}</c:barChart>${axes}`;
  await openExport(p, chartDocx(plot));
  // The longest bar (the first category) sits below the shortest, as on screen.
  const order = async () => {
    const { found } = await rows(p);
    const widest = Math.max(...found);
    if (widest < 50) return false;
    const first = (test: (n: number) => boolean) => found.findIndex(test);
    return first((n) => n > widest * 0.9) > first((n) => n > widest * 0.2 && n < widest * 0.45);
  };
  await expect.poll(order).toBe(true);
  await captureSheet(p, info, 3472);
});

test("#3472 an exported PDF clips a line at its axis range", async ({ page: p }) => {
  const plot = `<c:lineChart>${series([3, 2, 1], "FF0080", ["a", "b", "c"])}</c:lineChart>${axes}<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/><c:max val="2"/><c:min val="1"/></c:scaling></c:valAx>`;
  await openExport(p, chartDocx(plot, 12));
  const inked = async (from: number, to: number) => {
    const { found, unit } = await rows(p);
    return found.slice(from * unit, to * unit).reduce((sum, n) => sum + n, 0);
  };
  // The line shows inside the chart; above it, where the text is, none of its colour.
  await expect.poll(() => inked(200, 420)).toBeGreaterThan(50);
  expect(await inked(0, 160)).toBe(0);
});
