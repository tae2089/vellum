import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { anchor, emu } from "../docx-page/float-fixture";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/** A floating text box of two paragraphs. */
function docx() {
  const para = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const shape = `<wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(200)}" cy="${emu(90)}"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFFCC"/></a:solidFill></wps:spPr><wps:txbx><w:txbxContent>${para("first paragraph")}${para("second paragraph")}</w:txbxContent></wps:txbx></wps:wsp>`;
  const body = `<w:p>${anchor(shape, { width: 200, height: 90 })}<w:r><w:t> </w:t></w:r></w:p>`;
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

test("#3414 an exported PDF keeps every paragraph of a text box", async ({ page: p }, info) => {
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
  // Each paragraph on its own line, inside the box at the top left of the page.
  const top = async (text: string) => {
    const span = p.locator(".text-layer span").filter({ hasText: text }).first();
    await expect(span).toBeVisible();
    return (await span.boundingBox())?.y ?? Number.NaN;
  };
  const first = await top("first");
  await captureSheet(p, info, 3414);
  expect((await top("second")) - first).toBeGreaterThan(8);
});
