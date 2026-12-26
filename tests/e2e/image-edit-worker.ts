// A host can connect the standalone overlay to these PDFium operations in a
// dedicated Worker. Keep the test's WASM, image generation and rendering here.
import { createPdfFromImageRgba } from "../../packages/core/dist/pdf-convert-extract.js";
import type { NormalizedRect } from "../../packages/core/dist/types.js";
import {
  extractPageImageObjects,
  transformPageImageObject,
} from "../../packages/core/dist/worker/pdfium-image-edit.js";
import { savePdfDocument } from "../../packages/core/dist/worker/pdfium-page-ops.js";
import { PdfiumRuntime } from "../../packages/core/dist/worker/pdfium-runtime.js";

const runtime = new PdfiumRuntime();
const width = 600;
const height = 400;

function createSample() {
  const rgba = new Uint8Array(width * height * 4);
  const colors = [
    [18, 53, 93, 255],
    [23, 122, 143, 255],
    [92, 198, 181, 255],
    [255, 198, 93, 255],
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const disk = (x - 440) ** 2 + (y - 107) ** 2 < 56 ** 2;
      const ridge = Math.min(100 + Math.abs(x - 182) * 0.87, 168 + Math.abs(x - 365) * 0.75);
      const hill = 212 + Math.abs(x - 463) * 0.38;
      const shade = y > hill ? 2 : y > ridge ? 1 : disk ? 3 : 0;
      rgba.set(colors[shade], (y * width + x) * 4);
    }
  }
  return createPdfFromImageRgba(rgba, width, height);
}

function readPage() {
  const { pdfium, docHandle } = runtime.requireDoc();
  const [image] = extractPageImageObjects(pdfium, docHandle, 0, width, height);
  const pixels = runtime.renderPage(0, width, height, 0);
  return { image, pixels };
}

interface Request {
  wasm?: string;
  rect?: NormalizedRect;
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data.wasm) {
      await runtime.init(data.wasm);
      runtime.open(createSample(), "sample.pdf");
    }
    const { pdfium, docHandle } = runtime.requireDoc();
    const applied = data.rect
      ? transformPageImageObject(pdfium, docHandle, 0, 0, data.rect, width, height)
      : false;
    const beforeSave = readPage().image.rect;
    const bytes = new Uint8Array(savePdfDocument(pdfium, docHandle));
    runtime.close();
    runtime.open(bytes, "saved.pdf");
    const { image, pixels } = readPage();
    self.postMessage({ image, pixels, applied, beforeSave }, { transfer: [pixels] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
