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

/** A 100×50pt inline picture whose left half is cut off, turned upside down. */
function docx() {
  const picture = `<pic:pic><pic:blipFill><a:blip r:embed="img"/><a:srcRect l="50000"/></pic:blipFill><pic:spPr><a:xfrm rot="10800000"><a:off x="0" y="0"/><a:ext cx="${emu(100)}" cy="${emu(50)}"/></a:xfrm></pic:spPr></pic:pic>`;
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

test("#3557 an exported PDF crops and turns a picture as the screen does", async ({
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
          if (r > 180 && g < 60 && b < 100) red++;
          if (b > 180 && r < 80 && g < 130) blue++;
        }
        return { red, blue };
      });
  // Only the kept right half shows, so no crimson is left.
  await expect.poll(async () => (await colours()).blue).toBeGreaterThan(3000);
  await captureSheet(p, info, 3557);
  expect((await colours()).red).toBeLessThan(200);
});
