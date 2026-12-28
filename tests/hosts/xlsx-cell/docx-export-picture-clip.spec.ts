import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { redPng } from "../docx-table/png";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const picture =
  '<w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><wp:inline><wp:extent cx="762000" cy="762000"/><wp:docPr id="1" name="p"/><a:graphic><a:graphicData><a:blip r:embed="rId1"/></a:graphicData></a:graphic></wp:inline></w:drawing>';
const rels =
  '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/red.png"/></Relationships>';

/** A 60pt picture in a 20pt row at the top margin. */
function docx() {
  const body = `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="400" w:hRule="exact"/></w:trPr><w:tc><w:p><w:r>${picture}</w:r></w:p></w:tc></w:tr></w:tbl>`;
  const text = (xml: string) => new TextEncoder().encode(xml);
  return Array.from(
    buildStoredZip([
      {
        name: "[Content_Types].xml",
        data: text(
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
        ),
      },
      {
        name: "word/document.xml",
        data: text(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`),
      },
      { name: "word/_rels/document.xml.rels", data: text(rels) },
      { name: "word/media/red.png", data: redPng() },
    ]),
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

test("#3486 an exported PDF cuts a large picture at an exactly tall row", async ({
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
  // Red pixels of a band of the page, in points; the row is 54..74.
  const red = (top: number, height: number) =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate(
        (c: HTMLCanvasElement, [y, h]) => {
          const unit = c.width / c.clientWidth;
          const data =
            c.getContext("2d")?.getImageData(64 * unit, y * unit, 50 * unit, h * unit).data ?? [];
          let found = 0;
          for (let i = 0; i < data.length; i += 4)
            if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 255) < 80) found++;
          return found;
        },
        [top, height] as const,
      );
  await expect.poll(() => red(56, 16)).toBeGreaterThan(200);
  await captureSheet(p, info, 3486);
  expect(await red(78, 30)).toBe(0);
});
