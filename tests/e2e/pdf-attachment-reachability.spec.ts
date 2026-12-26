import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { PdfAttachment } from "../../packages/core/src/index.js";
import { replaceDocument } from "./replace-document";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const workerUrl = `/@fs/${path.resolve("tests/e2e/pdf-attachment-worker.ts").replaceAll(path.sep, "/")}`;

type Variant = "string" | "unlisted" | "both" | "separate";
type Fixture = { kind: "portfolio"; hasFile: boolean } | { kind: "names"; source: string };
type Reference = {
  count: number;
  attachments: { fileName: string; size: number; data: Uint8Array }[];
};

function nameTreePdf(variant: Variant) {
  const pair = variant === "both" || variant === "separate";
  const names = pair ? "(x.txt) 4 0 R (y.txt) 5 0 R" : "(x.txt) 4 0 R";
  const file = (name: string, stream: number) =>
    `<< /Type /Filespec /F (${name}) /EF << /F ${stream} 0 R >> >>`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [${names}] >> >> >>`,
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> >>",
    file("x.txt", 6),
    variant === "string" ? "(y.txt)" : file("y.txt", variant === "separate" ? 10 : 6),
    "<< /Type /EmbeddedFile /Length 3 >>\nstream\nABC\nendstream",
  ];
  if (variant === "separate") {
    objects.push(
      "null",
      "null",
      "null",
      "<< /Type /EmbeddedFile /Length 4 >>\nstream\nWXYZ\nendstream",
    );
  }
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
          fixture.kind === "names"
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
          // Keep the full comparison in the browser for the nested PDF.
          content: inner
            ? data.length === original.length && data.every((byte, i) => byte === original[i])
            : Array.from(data),
        });
        return {
          originalSize: original.length,
          inner: embedded?.attachments.map(({ fileName, data }) => ({
            fileName,
            data: Array.from(data),
          })),
          count: reference.count,
          reference: reference.attachments.map(compare),
          listed: listed.map(({ id, fileName, compressedSize }) => ({
            id,
            fileName,
            size: compressedSize,
          })),
          extracted: extracted.map((item) => ({ id: item.id, ...compare(item) })),
          skipped: extracted.filter((item) => item.skippedReason !== undefined).length,
        };
      } finally {
        worker.terminate();
      }
    },
    { apiUrl, workerUrl, fixture },
  );
}

type Result = Awaited<ReturnType<typeof inspect>>;

function expectFiles(result: Result, expected: Result["reference"]) {
  expect(result.count).toBe(expected.length);
  expect(result.reference).toEqual(expected);
  expect(result.listed.map(({ fileName, size }) => ({ fileName, size }))).toEqual(
    expected.map(({ fileName, size }) => ({ fileName, size })),
  );
  const ids = result.listed.map((item) => item.id);
  expect(new Set(ids).size).toBe(expected.length);
  expect(result.extracted).toHaveLength(expected.length);
  const byId = new Map(result.extracted.map(({ id, ...file }) => [id, file]));
  expect(byId.size).toBe(expected.length);
  expect(ids.map((id) => byId.get(id))).toEqual(result.reference);
  expect(result.skipped).toBe(0);
}

async function selectInPanel(page: Page, source: string, result: Result) {
  const viewer = page.locator("vellum-viewer");
  await replaceDocument(viewer, {
    name: "attachments.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(source, "ascii"),
  });
  const tools = viewer.locator("vellum-tools-hub");
  await tools.locator('[data-action="toggle-tools-hub"]').click();
  await tools.locator('[data-tool-tab="attachments"]').click();
  const panel = tools.locator("vellum-attachment-panel");
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  const selected = await panel.evaluateHandle((host) => {
    const events: { id: string; fileName: string; data: number[] }[] = [];
    host.addEventListener("attachment-download", (event) => {
      event.preventDefault();
      const { id, fileName, data } = (event as CustomEvent<{ attachment: PdfAttachment }>).detail
        .attachment;
      events.push({ id, fileName, data: Array.from(data) });
    });
    return events;
  });
  try {
    // Select in reverse order, using only the metadata ID supplied to a host.
    for (const i of [1, 0]) {
      const { id, fileName } = result.listed[i];
      const row = panel.locator(`[data-attachment-id="${id}"]`);
      await expect(row).toHaveCount(1);
      const button = row.locator('[data-action="download"]');
      await expect(button).toHaveAccessibleName(`Download ${fileName}`);
      await button.click();
      await expect.poll(() => selected.evaluate((events) => events.length)).toBe(1);
      expect(await selected.evaluate((events) => events.splice(0))).toEqual([
        { id, fileName, data: result.reference[i].content },
      ]);
    }
  } finally {
    await selected.dispose();
  }
}

for (const hasFile of [false, true]) {
  test(`an embedded ${hasFile ? "populated" : "empty"} portfolio is one byte-exact outer attachment (#1132)`, async ({
    page,
  }) => {
    const result = await inspect(page, { kind: "portfolio", hasFile });
    expect(result.inner).toEqual(hasFile ? [{ fileName: "x.txt", data: [65, 66, 67] }] : []);
    expectFiles(result, [{ fileName: "inner.pdf", size: result.originalSize, content: true }]);
  });
}

for (const variant of ["string", "unlisted", "both", "separate"] as const) {
  test(`attachment IDs follow the catalog name tree (${variant}) (#1135, #1136)`, async ({
    page,
  }) => {
    const source = nameTreePdf(variant);
    const result = await inspect(page, { kind: "names", source });
    const first = { fileName: "x.txt", size: 3, content: [65, 66, 67] };
    if (variant === "string" || variant === "unlisted") {
      expectFiles(result, [first]);
      return;
    }
    const second =
      variant === "both"
        ? { ...first, fileName: "y.txt" }
        : { fileName: "y.txt", size: 4, content: [87, 88, 89, 90] };
    expectFiles(result, [first, second]);
    if (variant === "separate") {
      expect(result.listed.map((item) => item.id)).toEqual(["att-6", "att-10"]);
    }
    await selectInPanel(page, source, result);
  });
}
