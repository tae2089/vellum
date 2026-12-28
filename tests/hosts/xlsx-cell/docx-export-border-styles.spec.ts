import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const border = '<w:pBdr><w:top w:val="double" w:sz="24" w:color="000000"/></w:pBdr>';
  const body = `<w:p><w:pPr>${border}</w:pPr><w:r><w:t>double</w:t></w:r></w:p>`;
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

test("#3489 an exported PDF keeps a double paragraph border as two lines", async ({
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
  // Separate dark strokes down a column well right of the word.
  const strokes = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data =
          c.getContext("2d")?.getImageData(Math.floor(c.width * 0.6), 0, 1, c.height / 3).data ??
          [];
        let count = 0;
        let inked = false;
        for (let i = 0; i < data.length; i += 4) {
          const dark = (data[i] ?? 255) < 140;
          if (dark && !inked) count++;
          inked = dark;
        }
        return count;
      });
  await expect.poll(strokes).toBe(2);
  await captureSheet(p, info, 3489);
});
