import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx(text = "세로 쓰기 AB", height = 'w:val="2400"', width = 1200) {
  const borders = ["top", "left", "bottom", "right"]
    .map((side) => `<w:${side} w:val="single" w:sz="8"/>`)
    .join("");
  const body = `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tr><w:trPr><w:trHeight ${height}/></w:trPr><w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:textDirection w:val="tbRl"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`,
  };
  return Array.from(
    buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    ),
  );
}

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

/** Dark pixels inside the cell, away from its border lines. */
const ink = (p: Page) =>
  p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const scale = c.width / c.clientWidth;
      // The cell starts at the page margin, 72pt, and is 60pt wide and 120pt high.
      const data =
        c.getContext("2d")?.getImageData(76 * scale, 76 * scale, 52 * scale, 100 * scale).data ??
        [];
      return data.filter((v, i) => i % 4 === 0 && v < 100).length;
    });

test("#2195 an exported PDF shows and finds the text of a vertical cell", async ({
  page: p,
}, info) => {
  await p.goto("/");
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (bytes) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(bytes),
    docx(),
  );
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect(button(p, "Page 1")).toBeVisible();
  await expect.poll(() => ink(p)).toBeGreaterThan(50);
  await captureSheet(p, info, 2195);
  await expect(p.locator(".text-layer").first()).toContainText("세로");
  await expect(p.locator(".text-layer").first()).toContainText("AB");
});

test("#3490 text of an exactly tall vertical cell does not run below it", async ({ page: p }) => {
  await p.goto("/");
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (bytes) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(bytes),
    docx("abcdefghijklmnopqrstuvwxyz", 'w:val="400" w:hRule="exact"', 4000),
  );
  await p
    .locator("#file-picker")
    .setInputFiles({ name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(pdf) });
  await expect(button(p, "Page 1")).toBeVisible();
  // The row is 20pt tall below the 54pt margin: its text first, then nothing well under it.
  const dark = (top: number, height: number) =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate(
        (c: HTMLCanvasElement, [y, h]) => {
          // One point is one CSS pixel at 100% zoom.
          const unit = c.width / c.clientWidth;
          const data =
            c.getContext("2d")?.getImageData(60 * unit, y * unit, 188 * unit, h * unit).data ?? [];
          return data.filter((v, i) => i % 4 === 0 && v < 100).length;
        },
        [top, height] as const,
      );
  await expect.poll(() => dark(58, 14)).toBeGreaterThan(20);
  expect(await dark(78, 120)).toBe(0);
});
