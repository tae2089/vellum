import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const emu = (pt: number) => pt * 12700;

function docx() {
  const stop = (pos: number, color: string) =>
    `<a:gs pos="${pos}"><a:srgbClr val="${color}"/></a:gs>`;
  const fill = `<a:gradFill><a:gsLst>${stop(0, "FF0000")}${stop(100000, "0000FF")}</a:gsLst><a:lin ang="0"/></a:gradFill>`;
  const shape = `<wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(200)}" cy="${emu(60)}"/></a:xfrm><a:prstGeom prst="rect"/>${fill}</wps:spPr></wps:wsp>`;
  const body = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(200)}" cy="${emu(60)}"/><a:graphic><a:graphicData>${shape}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const xml = `<w:document ${NS}><w:body>${body}</w:body></w:document>`;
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

test("#3753 an exported PDF keeps a shape's gradient", async ({ page: p }, info) => {
  // Bundling the exporter in the test is slow on a busy machine.
  test.setTimeout(120000);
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
  // Reddish and bluish pixels of the page.
  const colours = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        let red = 0;
        let blue = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [r = 0, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
          if (r > 150 && b < 90 && g < 60) red++;
          if (b > 150 && r < 90 && g < 60) blue++;
        }
        return Math.min(red, blue);
      });
  await expect.poll(colours).toBeGreaterThan(1000);
  await captureSheet(p, info, 3753);
});
