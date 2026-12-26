import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const workerUrl = `/@fs/${path.resolve("tests/e2e/pdf-attachment-worker.ts").replaceAll(path.sep, "/")}`;

type Variant = "string" | "unlisted" | "both";
type Fixture = { kind: "portfolio"; hasFile: boolean } | { kind: "shared"; source: string };
type Reference = {
  count: number;
  attachments: { fileName: string; size: number; data: Uint8Array }[];
};

function sharedStreamPdf(variant: Variant) {
  const names = variant === "both" ? "(x.txt) 4 0 R (y.txt) 5 0 R" : "(x.txt) 4 0 R";
  const file = (name: string) => `<< /Type /Filespec /F (${name}) /EF << /F 6 0 R >> >>`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${names}] >> >> >>`,
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>",
    file("x.txt"),
    variant === "string" ? "(y.txt)" : file("y.txt"),
    "<< /Type /EmbeddedFile /Length 3 >>\nstream\nABC\nendstream",
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return `${pdf}trailer\n<< /Root 1 0 R /Size ${size} >>\nstartxref\n${xref}\n%%EOF\n`;
}

async function inspect(page: Page, fixture: Fixture) {
  await page.goto("/");
  return page.evaluate(
    async ({ apiUrl, workerUrl, fixture }) => {
      const {
        createPdfPortfolio,
        listPdfAttachments,
        extractPdfAttachments,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const worker = new Worker(workerUrl, { type: "module" });
      const wasm = new URL("/vellum-assets/wasm", location.href).href;
      const pdfium = (bytes: Uint8Array) =>
        new Promise<Reference>((resolve, reject) => {
          worker.onmessage = ({ data }: MessageEvent<Reference | { error: string }>) => {
            if ("error" in data) reject(new Error(data.error));
            else resolve(data);
          };
          worker.onerror = (event) => reject(new Error(event.message));
          worker.postMessage({ wasm, bytes });
        });

      try {
        const abc = new Uint8Array([65, 66, 67]);
        const file = { fileName: "x.txt", mimeType: "text/plain", bytes: abc };
        const inner =
          fixture.kind === "portfolio" ? createPdfPortfolio(fixture.hasFile ? [file] : []) : null;
        const payload = inner ?? abc;
        const source =
          fixture.kind === "shared"
            ? new TextEncoder().encode(fixture.source)
            : createPdfPortfolio([
                { fileName: "inner.pdf", mimeType: "application/pdf", bytes: payload },
              ]);
        const original = payload.slice();
        const embedded = inner ? await pdfium(inner) : null;
        const reference = await pdfium(source);
        const listed = listPdfAttachments(source);
        // The outer attachment budget is exactly the size of inner.pdf. Bytes
        // belonging to its nested x.txt must not be billed as a second file.
        const extracted = await extractPdfAttachments(
          source,
          inner ? { maxTotalBytes: inner.length } : undefined,
        );
        const compare = ({ fileName, size, data }: Reference["attachments"][number]) => ({
          fileName,
          size,
          identical:
            data.length === original.length && data.every((byte, i) => byte === original[i]),
        });
        return {
          originalSize: original.length,
          inner: embedded?.attachments.map(({ fileName, data }) => ({
            fileName,
            data: Array.from(data),
          })),
          count: reference.count,
          reference: reference.attachments.map(compare),
          listed: listed.map(({ fileName, compressedSize }) => ({
            fileName,
            size: compressedSize,
          })),
          extracted: extracted.map(compare),
          skipped: extracted.filter((item) => item.skippedReason !== undefined).length,
        };
      } finally {
        worker.terminate();
      }
    },
    { apiUrl, workerUrl, fixture },
  );
}

function expectFiles(result: Awaited<ReturnType<typeof inspect>>, names: string[]) {
  const metadata = names.map((fileName) => ({ fileName, size: result.originalSize }));
  expect(result.count).toBe(names.length);
  expect(result.reference).toEqual(metadata.map((item) => ({ ...item, identical: true })));
  expect(result.listed).toEqual(metadata);
  expect(result.extracted).toEqual(result.reference);
  expect(result.skipped).toBe(0);
}

for (const hasFile of [false, true]) {
  test(`an embedded ${hasFile ? "populated" : "empty"} portfolio is one byte-exact outer attachment (#1132)`, async ({
    page,
  }) => {
    const result = await inspect(page, { kind: "portfolio", hasFile });
    expect(result.inner).toEqual(hasFile ? [{ fileName: "x.txt", data: [65, 66, 67] }] : []);
    expectFiles(result, ["inner.pdf"]);
  });
}

for (const variant of ["string", "unlisted", "both"] as const) {
  test(`shared attachment stream follows the catalog name tree (${variant}) (#1135)`, async ({
    page,
  }) => {
    const result = await inspect(page, { kind: "shared", source: sharedStreamPdf(variant) });
    expectFiles(result, variant === "both" ? ["x.txt", "y.txt"] : ["x.txt"]);
  });
}
