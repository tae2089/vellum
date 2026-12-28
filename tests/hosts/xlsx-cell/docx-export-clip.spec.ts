import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const cell = (text: string) =>
    `<w:tr><w:trPr><w:trHeight w:val="${text ? 360 : 800}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr><w:p><w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body><w:tbl>${cell("HHHHHHHHHH")}${cell("")}</w:tbl></w:body></w:document>`,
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

/** Dark pixels in the empty row under the 18pt one, which starts at the 54pt page margin. */
const inkBelow = (p: Page) =>
  p
    .locator(".viewport canvas")
    .first()
    .evaluate((c: HTMLCanvasElement) => {
      const scale = c.width / c.clientWidth;
      const data =
        c.getContext("2d")?.getImageData(76 * scale, 74 * scale, 150 * scale, 20 * scale).data ??
        [];
      return data.filter((v, i) => i % 4 === 0 && v < 100).length;
    });

test("#2846 an exported PDF cuts text off at an exactly tall row", async ({ page: p }, info) => {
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
  await expect(p.locator(".text-layer").first()).toContainText("HHHH");
  await captureSheet(p, info, 2846);
  expect(await inkBelow(p)).toBe(0);
});
