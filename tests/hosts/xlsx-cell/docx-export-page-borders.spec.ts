import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const side = (name: string) => `<w:${name} w:val="single" w:sz="48" w:color="FF0000"/>`;
  const sect = `<w:sectPr><w:pgBorders>${["top", "left", "bottom", "right"].map(side).join("")}</w:pgBorders></w:sectPr>`;
  const xml = `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>bordered page</w:t></w:r></w:p>${sect}</w:body></w:document>`;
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

test("#3717 an exported PDF keeps the page border", async ({ page: p }, info) => {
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
  const red = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        let found = 0;
        for (let i = 0; i < data.length; i += 4)
          if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 255) < 60 && (data[i + 2] ?? 255) < 60)
            found++;
        return found;
      });
  await expect.poll(red).toBeGreaterThan(2000);
  await captureSheet(p, info, 3717);
});
