import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { expect, type Page, test } from "@playwright/test";
import { build } from "vite";
import { buildStoredZip } from "../../../packages/core/src/adapters/docx/docx-serializer.js";
import { button } from "../edit-fixture";
import { captureSheet } from "../xlsx-style-fixture";

const ns = "http://schemas.openxmlformats.org";
const W = `${ns}/wordprocessingml/2006/main`;
const R = `${ns}/officeDocument/2006/relationships`;

/** An 8×8 green PNG. */
function png() {
  const crc = (data: Buffer) => {
    let c = 0xffffffff;
    for (const byte of data) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4);
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(8, 0);
  head.writeUInt32BE(8, 4);
  head.set([8, 2], 8);
  const row = Buffer.from([0, ...Array(8).fill([0, 160, 0]).flat()]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(Array(8).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function docx(full = false) {
  const picture = `<w:r><w:drawing><wp:inline xmlns:wp="${ns}/drawingml/2006/wordprocessingDrawing"><wp:extent cx="508000" cy="508000"/><a:graphic xmlns:a="${ns}/drawingml/2006/main"><a:graphicData uri="${ns}/drawingml/2006/picture"><pic:pic xmlns:pic="${ns}/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  // A picture as large as the page, behind everything, hung from the header.
  const background = `<w:r><w:drawing><wp:anchor xmlns:wp="${ns}/drawingml/2006/wordprocessingDrawing" behindDoc="1"><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="7560000" cy="10692000"/><wp:wrapNone/><a:graphic xmlns:a="${ns}/drawingml/2006/main"><a:graphicData uri="${ns}/drawingml/2006/picture"><pic:pic xmlns:pic="${ns}/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="img"/></pic:blipFill><pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`;
  const text = `<w:r><w:rPr><w:b/><w:color w:val="FF0000"/><w:sz w:val="36"/></w:rPr><w:t>머리글 Header</w:t></w:r>`;
  const rels = (id: string, type: string, target: string) =>
    `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/></Relationships>`;
  const encode = (xml: string) => new TextEncoder().encode(xml);
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": encode(
      `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>`,
    ),
    "word/document.xml": encode(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:r><w:t>Body text</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="h"/></w:sectPr></w:body></w:document>`,
    ),
    "word/_rels/document.xml.rels": encode(rels("h", "header", "header1.xml")),
    "word/header1.xml": encode(
      `<w:hdr xmlns:w="${W}" xmlns:r="${R}"><w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:color="0000FF"/></w:pBdr></w:pPr>${full ? background : picture}${text}</w:p></w:hdr>`,
    ),
    "word/_rels/header1.xml.rels": encode(rels("img", "image", "media/a.png")),
    "word/media/a.png": png(),
  };
  return Array.from(buildStoredZip(Object.entries(files).map(([name, data]) => ({ name, data }))));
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

async function open(p: Page, name: string, mimeType: string, bytes: number[]) {
  await p.goto("/");
  await p.locator("#file-picker").setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
  await expect(button(p, "Page 1")).toBeVisible();
  await expect(p.locator(".text-layer span").first()).toBeVisible();
}

/** Where the body text sits on its page, and how many pure red pixels the page shows. */
async function look(p: Page) {
  const slot = await p.locator(".page-slot").first().boundingBox();
  const body = await p.locator(".text-layer span", { hasText: "Body text" }).boundingBox();
  if (!slot || !body) throw new Error("no page");
  const reds = () =>
    p
      .locator(".viewport canvas")
      .first()
      .evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data ?? [];
        let count = 0;
        for (let i = 0; i < data.length; i += 4)
          if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 255) < 80 && (data[i + 2] ?? 255) < 80)
            count++;
        return count;
      });
  await expect.poll(reds).toBeGreaterThan(0);
  return { x: body.x - slot.x, y: body.y - slot.y, red: await reds() };
}

test("#2511 an exported PDF keeps the header readable beside its picture", async ({
  page: p,
}, info) => {
  const bytes = docx();
  await open(
    p,
    "a.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    bytes,
  );
  const screen = await look(p);
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (b) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(b),
    bytes,
  );
  await open(p, "a.pdf", "application/pdf", pdf);
  await captureSheet(p, info, 2511);
  const exported = await look(p);
  expect(exported.red).toBeGreaterThan(screen.red * 0.5);
  expect(Math.abs(exported.x - screen.x)).toBeLessThan(4);
  expect(Math.abs(exported.y - screen.y)).toBeLessThan(6);
  await expect(p.locator(".text-layer").first()).toContainText("머리글 Header");
});

test("#2511 a full page header picture stays under the exported text", async ({ page: p }) => {
  await p.goto("/");
  await p.addScriptTag({ content: await exporter() });
  const pdf = await p.evaluate(
    (b) =>
      (
        window as unknown as { vellumExport: { exportDocx(b: number[]): Promise<number[]> } }
      ).vellumExport.exportDocx(b),
    docx(true),
  );
  await open(p, "a.pdf", "application/pdf", pdf);
  // The header's red letters show on the green page, and the body is found.
  expect((await look(p)).red).toBeGreaterThan(50);
  await expect(p.locator(".text-layer").first()).toContainText("Body text");
});
