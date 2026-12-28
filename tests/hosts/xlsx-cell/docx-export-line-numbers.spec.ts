import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

function docx() {
  const lines = ["alpha", "beta", "gamma"]
    .map((word) => `<w:p><w:r><w:t>${word}</w:t></w:r></w:p>`)
    .join("");
  const xml = `<w:document xmlns:w="${W}"><w:body>${lines}<w:sectPr><w:lnNumType w:countBy="1"/></w:sectPr></w:body></w:document>`;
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

test("#3560 line numbers of an exported PDF are seen but not selected with the text", async ({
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
  const layer = p.locator(".text-layer").first();
  await expect(layer).toContainText("gamma");
  // Ink left of the text, where the numbers stand.
  const ink = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const unit = c.width / c.clientWidth;
        const data =
          c.getContext("2d")?.getImageData(20 * unit, 54 * unit, 30 * unit, 60 * unit).data ?? [];
        return data.filter((v, i) => i % 4 === 0 && v < 180).length;
      });
  await expect.poll(ink).toBeGreaterThan(5);
  await captureSheet(p, info, 3560);
  await expect(layer).not.toContainText("1");
});
