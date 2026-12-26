import path from "node:path";
import { expect, test } from "@playwright/test";
import { attachmentArrayItems } from "../../packages/core/src/pdf-attachment-paths.js";
import {
  attachmentFields,
  attachmentReference,
  attachmentValue,
  pdfDictionaryEntries,
} from "../../packages/core/src/pdf-attachment-values.js";
import { readClassicSource } from "../../packages/core/src/pdf-classic-xref.js";
import { splitObjectStream } from "../../packages/core/src/pdf-object-parser.js";
import { batesFontOptions, batesFontPdf } from "./bates-font-selection-fixture";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const labels = ["REV-001", "REV-002", "REV-003"];
const expectedFont = { shared: "VBates3", direct: "VBates1", inherited: "VBates4" } as const;

// Inspect the active revision. Reading the whole file as text would also find
// the original dictionaries that the incremental writer has superseded.
function pageFonts(bytes: Uint8Array) {
  const { objects, fields } = readClassicSource(bytes);
  const map = new Map(objects.map((object) => [object.objectNumber, object]));
  const dict = (ref?: string) => attachmentFields(attachmentValue(ref, map));
  const catalog = dict(fields.get("Root"));
  const pages = dict(catalog.get("Pages"));
  return Array.from(attachmentArrayItems(pages.get("Kids") ?? ""), (ref) => {
    const page = dict(ref);
    const resources = dict(page.get("Resources") ?? pages.get("Resources"));
    const fontRef = resources.get("Font");
    const fonts = Array.from(
      pdfDictionaryEntries(attachmentValue(fontRef, map)),
      ({ name, value }) => ({
        name,
        ref: value,
        base: dict(value).get("BaseFont"),
      }),
    );
    const contents = page.get("Contents") ?? "";
    const last = contents.startsWith("[")
      ? Array.from(attachmentArrayItems(contents)).at(-1)
      : contents;
    const body = attachmentReference(last, map)?.bodyBytes;
    const split = body && splitObjectStream(body);
    if (!body || !split) throw new Error("Missing page content");
    const stream = new TextDecoder().decode(body.subarray(split.dataStart, split.dataEnd));
    const names = Array.from(stream.matchAll(/\/(\w+)\s+[\d.]+\s+Tf\b/g), (match) => match[1]);
    return { fontRef, fonts, names };
  });
}

function checkBindings(
  original: Uint8Array,
  stamped: Uint8Array,
  layout: keyof typeof expectedFont,
) {
  const before = pageFonts(original);
  const after = pageFonts(stamped);
  const added = expectedFont[layout];
  expect(before).toHaveLength(3);
  expect(after).toHaveLength(3);
  for (const [i, page] of after.entries()) {
    const existing = before[i].fonts;
    expect(existing.map(({ name }) => name)).not.toContain(added);
    expect(page.fonts.filter(({ name }) => name !== added)).toEqual(existing);
    expect(page.fonts.filter(({ name }) => name === added)).toEqual([
      { name: added, ref: expect.stringMatching(/^\d+ 0 R$/), base: "/Helvetica" },
    ]);
    expect(page.names).toEqual([added]);
    if (layout === "shared") expect(page.fontRef).toBe("6 0 R");
  }
}

for (const layout of ["shared", "direct", "inherited"] as const) {
  test(`Bates uses a free font name with ${layout} page resources, including after save and reopen (#915, #1571)`, async ({
    page,
  }) => {
    const original = batesFontPdf(layout);
    await page.goto("/");
    const result = await page.evaluate(
      async ({ apiUrl, input, options }) => {
        const {
          applyHeadersFootersAndBates,
          PdfWorkerClient,
        }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
        const source = new Uint8Array(input);
        const client = new PdfWorkerClient();
        const width = 540;
        const height = 360;
        async function read(bytes: Uint8Array) {
          const { pages } = await client.open(bytes, "edition.pdf");
          const result = [];
          for (const { pageIndex } of pages) {
            const texts = (await client.getTextObjects(pageIndex)).map(({ text }) => text);
            const pixels = await client.render(pageIndex, width, height, 0);
            result.push({ texts, pixels });
          }
          return result;
        }
        // The original page has a white lower-right corner. All three original
        // fonts draw outside it, including the caption on the same baseline.
        function compare(before: Uint8ClampedArray, after: Uint8ClampedArray) {
          const source = new Uint32Array(before.buffer, before.byteOffset, width * height);
          const saved = new Uint32Array(after.buffer, after.byteOffset, width * height);
          let changedOutside = 0;
          let stampInk = 0;
          for (let i = 0; i < width * height; i++) {
            const offset = 4 * i;
            if (i % width >= 390 && i >= 294 * width) {
              if (after[offset] < 192) stampInk++;
            } else if (source[i] !== saved[i]) {
              changedOutside++;
            }
          }
          return { changedOutside, stampInk };
        }
        try {
          await client.init(new URL("/vellum-assets/wasm", location.href).href);
          const before = await read(source);
          await client.close();
          const { bytes, batesLabels, warnings } = applyHeadersFootersAndBates(source, options);
          await client.open(bytes, "numbered.pdf");
          const saved = await client.saveDocument();
          await client.close();
          const reopened = await read(saved);
          return {
            stamped: Array.from(bytes),
            labels: batesLabels,
            warnings,
            pages: reopened.map(({ texts, pixels }, i) => ({
              original: before[i].texts,
              texts,
              ...compare(before[i].pixels, pixels),
            })),
          };
        } finally {
          client.dispose();
        }
      },
      { apiUrl, input: Array.from(original), options: batesFontOptions },
    );

    checkBindings(original, Uint8Array.from(result.stamped), layout);
    expect(result.warnings).toEqual([]);
    expect(result.labels).toEqual(labels);
    expect(result.pages).toHaveLength(3);
    for (const [i, output] of result.pages.entries()) {
      expect(output.original).toHaveLength(3);
      expect(output.original.every((text) => text.length > 0)).toBe(true);
      // PDFium may append one word separator to the caption when a second
      // text object appears on its baseline. Check the actual stamp separately.
      const [title, subtitle, caption] = output.original;
      expect(output.texts.slice(0, 2)).toEqual([title, subtitle]);
      expect([caption, `${caption} `]).toContain(output.texts[2]);
      expect(output.texts.slice(3)).toEqual([labels[i]]);
      expect(output.changedOutside).toBe(0);
      expect(output.stampInk).toBeGreaterThan(60);
    }
  });
}
