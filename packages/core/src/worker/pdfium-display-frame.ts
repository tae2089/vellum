import type { AnnotationRect } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import { normalizedPointToPdf } from "./pdfium-coords.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

export function textBounds(pdfium: PdfiumModule, text: number, error: () => VellumError) {
  return withWasmBuffers(pdfium, ({ malloc }) => {
    const ptr = malloc(16, "annotation text bounds");
    if (!pdfium._FPDFPageObj_GetBounds(text, ptr, ptr + 4, ptr + 8, ptr + 12)) throw error();
    const offset = ptr >> 2;
    const [left, bottom, right, top] = pdfium.HEAPF32.subarray(offset, offset + 4);
    if (!(right > left && top > bottom)) throw error();
    return { left, bottom, right, top };
  });
}

export function displayFrame(
  pdfium: PdfiumModule,
  page: number,
  pageInfo: PageInfo,
  rect: AnnotationRect,
) {
  // Preserve the direction of display-right even on a cropped or rotated PDF page.
  const point = (x: number, y: number) => normalizedPointToPdf(pdfium, page, { x, y }, pageInfo);
  const start = point(rect.x, rect.y);
  const end = point(rect.x + rect.width, rect.y);
  const opposite = point(rect.x + rect.width, rect.y + rect.height);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const width = Math.hypot(dx, dy);
  const height = Math.hypot(opposite.x - end.x, opposite.y - end.y);
  if (!(width > 0 && height > 0))
    throw new VellumError("PAGE_OPERATION_FAILED", "Empty PDF display frame.");
  const angle = Math.atan2(dy, dx);
  return {
    width,
    height,
    cx: (start.x + opposite.x) / 2,
    cy: (start.y + opposite.y) / 2,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
  };
}
