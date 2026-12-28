import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const WORDS = ["일반 한글 문단입니다.", "표_헤더_A", "값 100 검토 문장"];

function docx() {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${WORDS.map(p).join("")}</w:body></w:document>`,
  };
  return Array.from(
    buildStoredZip(
      Object.entries(files).map(([name, xml]) => ({ name, data: new TextEncoder().encode(xml) })),
    ),
  );
}

/** The export code bundled for the page, so the test runs against every host and browser. */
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

test("#2536 an exported DOCX keeps its Korean text searchable", async ({ page: p }, info) => {
  await p.goto("/");
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (bytes) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(bytes),
    docx(),
  );
  await p.locator("#file-picker").setInputFiles({
    name: "exported.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(pdf),
  });
  await expect(button(p, "Page 1")).toBeVisible();
  const layer = p.locator(".text-layer").first();
  for (const words of WORDS) await expect(layer).toContainText(words);
  await expect(p.getByText("No substitute is available")).toHaveCount(0);
  await captureSheet(p, info, 2536);
});
