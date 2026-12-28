import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { anchor, emu } from "../docx-page/float-fixture";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
/** A 4×4 crimson square. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR4nGO4I2IDRwzEcQDxwxLBRAwpIgAAAABJRU5ErkJggg==";

const xfrm = (x: number, width: number) =>
  `<a:xfrm><a:off x="${emu(x)}" y="0"/><a:ext cx="${emu(width)}" cy="${emu(60)}"/></a:xfrm>`;

/** A group of a 100pt picture with a white box over its right half. */
function docx() {
  const pic = `<pic:pic><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr>${xfrm(0, 100)}</pic:spPr></pic:pic>`;
  const box = `<wps:wsp><wps:spPr>${xfrm(50, 50)}<a:prstGeom prst="rect"/><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></wps:spPr></wps:wsp>`;
  const group = `<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${emu(100)}" cy="${emu(60)}"/><a:chOff x="0" y="0"/><a:chExt cx="${emu(100)}" cy="${emu(60)}"/></a:xfrm></wpg:grpSpPr>${pic}${box}</wpg:wgp>`;
  const parts = {
    "word/document.xml": `<w:document ${NS}><w:body><w:p>${anchor(group, { width: 100, height: 60 })}<w:r><w:t> </w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="img" Type="image" Target="media/dot.png"/></Relationships>',
  };
  const entries = Object.entries(parts).map(([name, xml]) => ({
    name,
    data: new TextEncoder().encode(xml),
  }));
  entries.push({ name: "word/media/dot.png", data: new Uint8Array(Buffer.from(PNG, "base64")) });
  return Array.from(buildStoredZip(entries));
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

test("#3431 an exported PDF keeps the box over a grouped picture", async ({ page: p }, info) => {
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
  // Crimson pixels of a part of the page, in points from its left, below the 54pt margin.
  const crimson = (left: number) =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement, x) => {
        const unit = c.width / c.clientWidth;
        const data =
          c.getContext("2d")?.getImageData(x * unit, 60 * unit, 30 * unit, 40 * unit).data ?? [];
        let found = 0;
        for (let i = 0; i < data.length; i += 4)
          if ((data[i] ?? 0) > 180 && (data[i + 1] ?? 255) < 90) found++;
        return found;
      }, left);
  await expect.poll(() => crimson(64)).toBeGreaterThan(500);
  await captureSheet(p, info, 3431);
  expect(await crimson(114)).toBe(0);
});
