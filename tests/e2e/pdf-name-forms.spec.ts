import path from "node:path";
import { expect, test } from "@playwright/test";
import { attachmentArrayItems } from "../../packages/core/src/pdf-attachment-paths.js";
import {
  attachmentReference,
  attachmentValue,
  pdfDictionaryEntries,
} from "../../packages/core/src/pdf-attachment-values.js";
import { readClassicSource } from "../../packages/core/src/pdf-classic-xref.js";
import { splitObjectStream } from "../../packages/core/src/pdf-object-parser.js";
import { chartCaption, chartKey, chartTitle, nameFormsPdf } from "./pdf-name-forms-fixture";

const distBase = `/@fs/${path.resolve("packages/core/dist").replaceAll(path.sep, "/")}/`;
const fixture = `/@fs/${path.resolve("tests/e2e/pdf-name-forms-fixture.ts").replaceAll(path.sep, "/")}`;
const operations = ["source", "metadata", "annotations", "forms", "pdfa2b", "pdfa3b"] as const;
type Operation = (typeof operations)[number];

function inspect(bytes: Uint8Array) {
  const { objects, fields } = readClassicSource(bytes);
  const map = new Map(objects.map((o) => [o.objectNumber, o]));
  // Keep duplicate keys until after comparing the decoded names. A Map alone
  // could silently mask the original Metadata entry beside its replacement.
  function entries(value?: string) {
    return Array.from(pdfDictionaryEntries(attachmentValue(value, map)), ({ name, value }) => {
      const key = name.replace(/#([0-9a-f]{2})/gi, (_, hex) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      );
      return [key, value] as const;
    });
  }
  function stream(ref?: string) {
    const body = attachmentReference(ref, map)?.bodyBytes;
    const split = body && splitObjectStream(body);
    if (!body || !split) throw new Error("Missing referenced stream in studio report");
    return body.subarray(split.dataStart, split.dataEnd);
  }
  const first = (value = "") => attachmentArrayItems(value).next().value;
  const root = entries(fields.get("Root"));
  const catalog = new Map(root);
  const pages = new Map(entries(catalog.get("Pages")));
  const page = new Map(entries(first(pages.get("Kids"))));
  const form = new Map(entries(catalog.get("AcroForm")));
  const note = new Map(entries(first(page.get("Annots"))));
  const field = new Map(entries(first(form.get("Fields"))));
  const info = new Map(entries(fields.get("Info")));
  const metadata = root.filter(([key]) => key === "Metadata").map(([, ref]) => ref);
  return {
    catalog,
    page,
    note,
    field,
    info,
    metadata,
    xmp: metadata.length ? new TextDecoder().decode(stream(metadata[0])) : "",
    content: stream(page.get("Contents")),
  };
}

function checkMetadata(doc: ReturnType<typeof inspect>, operation: Operation) {
  if (operation === "metadata") {
    expect(doc.metadata).toEqual([]);
    expect(doc.page.has("PieceInfo")).toBe(false);
    expect(doc.info.size).toBe(0);
    return;
  }
  expect(doc.metadata).toHaveLength(1);
  expect(doc.page.get("PieceInfo")).toContain("(Print run)");
  expect(doc.info.get("Title")).toBe(`(${chartTitle})`);
  if (operation === "pdfa2b" || operation === "pdfa3b") {
    expect(doc.metadata[0]).not.toBe("6 0 R");
    expect(doc.xmp).toContain(`pdfaid:part="${operation === "pdfa2b" ? 2 : 3}"`);
    expect(doc.xmp).toContain('pdfaid:conformance="B"');
    expect(doc.xmp).toContain(chartTitle);
    expect(doc.xmp).not.toContain("Studio proof");
  } else {
    expect(doc.xmp).toContain("Studio proof");
  }
}

function checkDocument(bytes: Uint8Array, operation: Operation, content: Uint8Array) {
  const doc = inspect(bytes);
  expect(doc.content).toEqual(content);
  expect(doc.catalog.get("MetadataVersion")).toBe("(Edition 1)");
  expect(doc.catalog.get("AcroFormLabel")).toBe("(Review)");
  expect(doc.catalog.get("StudioKey")).toBe(`(${chartKey})`);
  expect(doc.page.get("PieceInfoLabel")).toBe("(Batch)");
  expect(doc.page.get("AnnotsLabel")).toBe("(Notes)");
  expect(doc.page.has("Annots")).toBe(operation !== "annotations");
  expect(doc.catalog.has("AcroForm")).toBe(operation !== "forms");
  if (operation !== "annotations") expect(doc.note.get("Contents")).toBe("(Approved proof)");
  if (operation !== "forms") {
    expect(doc.field.get("T")).toBe("(Edition)");
    expect(doc.field.get("V")).toBe("(Spring)");
  }
  checkMetadata(doc, operation);
}

for (const spelling of ["plain", "escaped"] as const) {
  test(`cleanup and PDF/A conversion preserve the chart with ${spelling} PDF names (#1319)`, async ({
    page,
  }) => {
    await page.goto("/");
    const content = inspect(nameFormsPdf("plain")).content;
    const session = await page.evaluateHandle(
      async ({ fixture, distBase, spelling }) => {
        const { nameFormsSteps }: typeof import("./pdf-name-forms-fixture.js") = await import(
          fixture
        );
        const { PdfWorkerClient }: typeof import("../../packages/core/src/index.js") = await import(
          `${distBase}index.js`
        );
        const copies = await nameFormsSteps(distBase, spelling);
        const client = new PdfWorkerClient();
        await client.init(new URL("/vellum-assets/wasm", location.href).href);
        const read = async (operation: Operation) => {
          const bytes = copies[operation];
          const { pageCount } = await client.open(bytes, "studio.pdf");
          try {
            const texts = (await client.getTextObjects(0)).map(({ text }) => text);
            const rgba = await client.render(0, 612, 792, 0);
            const bars = [433, 363, 293].map((y) => {
              const offset = ((792 - y) * 612 + 190) * 4;
              return Array.from(rgba.subarray(offset, offset + 3));
            });
            return { pageCount, texts, bars, bytes: Array.from(bytes) };
          } finally {
            await client.close();
          }
        };
        return { read, client };
      },
      { fixture, distBase, spelling },
    );
    try {
      for (const operation of operations) {
        await test.step(operation, async () => {
          const result = await session.evaluate(({ read }, op) => read(op), operation);
          checkDocument(Uint8Array.from(result.bytes), operation, content);
          expect(result.pageCount).toBe(1);
          expect(result.texts).toContain(chartTitle);
          expect(result.texts).toContain(chartCaption);
          const colors = [
            [28, 94, 171],
            [15, 143, 128],
            [232, 140, 43],
          ];
          for (const [i, rgb] of colors.entries()) {
            for (const [j, expected] of rgb.entries()) {
              expect(Math.abs(result.bars[i][j] - expected)).toBeLessThan(4);
            }
          }
        });
      }
    } finally {
      await session.evaluate(({ client }) => client.dispose());
      await session.dispose();
    }
  });
}
