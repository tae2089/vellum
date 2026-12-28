import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const run = (rPr: string) =>
    `<w:p><w:r><w:rPr><w:sz w:val="48"/>${rPr}</w:rPr><w:t>MMMMMMMM</w:t></w:r></w:p>`;
  const body =
    run('<w:shd w:val="pct50" w:color="00A000" w:fill="FFFF00"/>') +
    run('<w:bdr w:val="single" w:sz="16" w:color="FF0000"/>');
  const xml = `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
  return Array.from(
    buildStoredZip([{ name: "word/document.xml", data: new TextEncoder().encode(xml) }]),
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

test("#3469 an exported PDF keeps character borders and shading patterns", async ({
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
  /** Green pattern pixels and red border pixels of the page. */
  const colours = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        let green = 0;
        let red = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [r = 0, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
          if (g > 100 && r < 120 && b < 80) green++;
          if (r > 180 && g < 90 && b < 90) red++;
        }
        return { green, red };
      });
  await expect.poll(async () => (await colours()).green).toBeGreaterThan(300);
  await captureSheet(p, info, 3469);
  expect((await colours()).red).toBeGreaterThan(100);
});
