import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const borders = ["top", "left", "bottom", "right"]
    .map((side) => `<w:${side} w:val="single" w:sz="8"/>`)
    .join("");
  const body = `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tr><w:trPr><w:trHeight w:val="2400"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/><w:textDirection w:val="tbRl"/></w:tcPr><w:p><w:r><w:t>세로 쓰기 AB</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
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
