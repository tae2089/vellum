import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";
import { twoColourPng } from "./two-colour-png";

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const emu = (pt: number) => pt * 12700;

function docx() {
  const picture = `<pic:pic><pic:blipFill><a:blip r:embed="img"><a:grayscl/><a:alphaModFix amt="50000"/></a:blip></pic:blipFill><pic:spPr/></pic:pic>`;
  const body = `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${emu(100)}" cy="${emu(50)}"/><a:graphic><a:graphicData>${picture}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const files = {
    "word/document.xml": `<w:document ${NS}><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels":
      '<Relationships><Relationship Id="img" Type="image" Target="media/a.png"/></Relationships>',
  };
  const entries = Object.entries(files).map(([name, xml]) => ({
    name,
    data: new TextEncoder().encode(xml),
  }));
  entries.push({ name: "word/media/a.png", data: twoColourPng() });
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

test("#3752 an exported PDF keeps a picture grey and see-through", async ({ page: p }, info) => {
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
  // Coloured pixels, and grey ones neither white nor black, of the page.
  const look = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        let coloured = 0;
        let grey = 0;
        for (let i = 0; i < data.length; i += 4) {
          const [r = 0, g = 0, b = 0] = [data[i], data[i + 1], data[i + 2]];
          if (Math.max(r, g, b) - Math.min(r, g, b) > 40) coloured++;
          else if (r > 100 && r < 230) grey++;
        }
        return { coloured, grey };
      });
  await expect.poll(async () => (await look()).grey).toBeGreaterThan(3000);
  await captureSheet(p, info, 3752);
  expect((await look()).coloured).toBeLessThan(300);
});
