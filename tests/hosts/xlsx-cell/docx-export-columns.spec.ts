import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const lines = Array.from(
    { length: 80 },
    (_, i) => `<w:p><w:r><w:t>column line ${i + 1}</w:t></w:r></w:p>`,
  ).join("");
  const sect = '<w:cols w:num="2" w:sep="1" w:space="720"/><w:lnNumType w:countBy="1"/>';
  const files = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    "word/document.xml": `<w:document xmlns:w="${W}"><w:body>${lines}<w:sectPr>${sect}</w:sectPr></w:body></w:document>`,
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

test("#3471 an exported PDF keeps the column rule and the line numbers", async ({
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
  // Dark pixels in the gap between the columns (the rule) and left of the first one (numbers).
  const ink = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const s = c.width / c.clientWidth;
        const dark = (x: number, w: number) =>
          (c.getContext("2d")?.getImageData(x * s, 200 * s, w * s, 300 * s).data ?? []).filter(
            (v, i) => i % 4 === 0 && v < 140,
          ).length;
        const scale = c.clientWidth / 612;
        return Math.min(dark(300 * scale, 12 * scale), dark(40 * scale, 26 * scale));
      });
  await expect.poll(ink).toBeGreaterThan(30);
  await captureSheet(p, info, 3471);
});
