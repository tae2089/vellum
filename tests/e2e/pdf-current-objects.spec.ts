import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { initialRevisionPdf, revisionPdf } from "./pdf-current-objects-fixture";
import { replaceDocument } from "./replace-document";

const apiUrl = `/@fs/${path.resolve("packages/core/dist/index.js").replaceAll(path.sep, "/")}`;
const workerUrl = `/@fs/${path.resolve("tests/e2e/pdf-attachment-worker.ts").replaceAll(path.sep, "/")}`;

type FileData = { fileName: string; size: number; data: Uint8Array };
type Reference = { count: number; attachments: FileData[] };
type Revision = {
  pdf: Buffer;
  name: string;
  visible: boolean;
  fileName: string;
  content: string;
};

async function inspect(page: Page, pdf: Buffer) {
  return page.evaluate(
    async ({ apiUrl, workerUrl, source }) => {
      const {
        extractPdfLayers,
        listPdfAttachments,
        extractPdfAttachments,
      }: typeof import("../../packages/core/src/index.js") = await import(apiUrl);
      const bytes = new Uint8Array(source);
      const worker = new Worker(workerUrl, { type: "module" });
      try {
        const reference = await new Promise<Reference>((resolve, reject) => {
          worker.onmessage = ({ data }: MessageEvent<Reference | { error: string }>) => {
            if ("error" in data) reject(new Error(data.error));
            else resolve(data);
          };
          worker.onerror = (event) => reject(new Error(event.message));
          worker.postMessage({ wasm: new URL("/vellum-assets/wasm", location.href).href, bytes });
        });
        const serialize = ({ fileName, size, data }: FileData) => ({
          fileName,
          size,
          data: Array.from(data),
        });
        return {
          count: reference.count,
          native: reference.attachments.map(serialize),
          layers: extractPdfLayers(bytes).map(({ name, visible }) => ({ name, visible })),
          listed: listPdfAttachments(bytes).map(({ fileName, compressedSize }) => ({
            fileName,
            size: compressedSize,
          })),
          extracted: (await extractPdfAttachments(bytes)).map(serialize),
        };
      } finally {
        worker.terminate();
      }
    },
    { apiUrl, workerUrl, source: Array.from(pdf) },
  );
}

// Sample the unlettered part of the status bar. Only the draft layer covers the mint band.
async function drawingStatus(canvas: Locator) {
  return canvas.evaluate((node) => {
    const { width, height } = node as HTMLCanvasElement;
    const context = (node as HTMLCanvasElement).getContext("2d");
    if (!context || !width || !height) return "pending";
    const [r, g, b, a] = context.getImageData(width * 0.78, height * 0.41, 1, 1).data;
    if (a === 255 && r > 245 && g > 175 && g < 220 && b < 90) return "draft";
    if (a === 255 && r > 220 && r < 245 && g > 235 && b > 230) return "approved";
    return [r, g, b, a];
  });
}

async function checkViewer(viewer: Locator, { pdf, name, visible, fileName, content }: Revision) {
  await replaceDocument(viewer, {
    name: "project-record.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  const slot = viewer.locator('.page-slot[data-page="0"]');
  await expect(slot.locator(".text-layer")).toContainText("Project record");
  await expect
    .poll(() => drawingStatus(slot.locator("canvas")))
    .toBe(visible ? "draft" : "approved");

  const tools = viewer.locator("vellum-tools-hub");
  await tools.locator('[data-action="toggle-tools-hub"]').click();
  await tools.locator('[data-tool-tab="layers"]').click();
  const panel = tools.locator("vellum-layer-panel");
  await expect(panel.locator(".layer-name")).toHaveText([name]);
  await expect(panel.getByRole("checkbox", { name, exact: true })).toBeChecked({
    checked: visible,
  });
  await tools.locator('[data-tool-tab="attachments"]').click();
  const attachments = tools.locator("vellum-attachment-panel");
  await expect(attachments.locator(".att-item")).toHaveCount(1);
  await expect(attachments.locator(".att-name")).toHaveAttribute("title", fileName);
  await expect(attachments.locator(".att-sub")).toContainText(`${content.length} B`);
  await expect(attachments.locator('[data-action="download"]')).toBeEnabled();
  const selected = await attachments.evaluateHandle((node) => {
    const received: number[][] = [];
    node.addEventListener(
      "attachment-download",
      (event) => {
        event.preventDefault();
        const file = (event as CustomEvent<{ attachment: FileData }>).detail.attachment;
        received.push(Array.from(file.data));
      },
      { once: true },
    );
    return received;
  });
  await attachments.locator('[data-action="download"]').click();
  await expect.poll(() => selected.jsonValue()).toEqual([Array.from(Buffer.from(content))]);
  await selected.dispose();
  await tools.locator('[data-action="close-tools-hub"]').click();
}

for (const [first, last] of [
  ["packed", "packed"],
  ["plain", "packed"],
  ["packed", "plain"],
] as const) {
  test(`latest PDF layers and attachments survive a ${first} to ${last} incremental update (#1523)`, async ({
    page,
  }) => {
    const original = initialRevisionPdf(first);
    const updated = revisionPdf(first, last);
    expect(updated.subarray(0, original.length).equals(original)).toBe(true);
    await page.goto("/");
    const viewer = page.locator("vellum-viewer");
    await expect(viewer).toBeVisible();
    for (const revision of [
      { pdf: original, name: "Draft layer", visible: true, fileName: "old.txt", content: "OLD" },
      {
        pdf: updated,
        name: "Final layer",
        visible: false,
        fileName: "new.txt",
        content: "NEW DATA",
      },
    ]) {
      await test.step(revision.name, async () => {
        const { pdf, name, visible, fileName, content } = revision;
        const { count, native, layers, listed, extracted } = await inspect(page, pdf);
        const data = Array.from(Buffer.from(content));
        expect(count).toBe(1);
        expect(native).toEqual([{ fileName, size: data.length, data }]);
        expect(layers).toEqual([{ name, visible }]);
        expect(listed).toEqual([{ fileName, size: data.length }]);
        expect(extracted).toEqual(native);
        await checkViewer(viewer, revision);
      });
    }
  });
}
