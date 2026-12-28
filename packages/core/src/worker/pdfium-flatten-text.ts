import { layoutFreeText } from "../annotation-text-layout.js";
import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import { createImageObjFromRgba, isNonAsciiText } from "./pdfium-annot-appearance.js";
import { createAnnotTextObject, type VisualAnnotPdfiumModule } from "./pdfium-annot-visuals.js";
import { displayFrame, textBounds } from "./pdfium-display-frame.js";

function textError() {
  return new VellumError("PAGE_OPERATION_FAILED", "Failed to flatten the PDF text box.");
}

export function rasterizeFreeText(
  layout: ReturnType<typeof layoutFreeText>,
  width: number,
  height: number,
  color: Annotation["color"],
) {
  const scale = Math.min(2, 2048 / Math.max(width, height));
  const canvas =
    typeof OffscreenCanvas === "undefined"
      ? null
      : new OffscreenCanvas(
          Math.max(1, Math.round(width * scale)),
          Math.max(1, Math.round(height * scale)),
        );
  const ctx = canvas?.getContext("2d");
  if (!ctx || !canvas)
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      "Cannot flatten non-ASCII annotation text without a Unicode rasterizer.",
    );
  const { size, lines, insetX, insetY, lineHeight } = layout;
  ctx.font = `${size * scale}px Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif`;
  ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a / 255})`;
  for (let i = 0; i < lines.length && insetY + i * lineHeight < height; i++) {
    if (lines[i]) ctx.fillText(lines[i], insetX * scale, layout.baselines[i] * scale);
  }
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, rgba: pixels.data };
}

function appendLine(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  objects: number[],
  frame: ReturnType<typeof displayFrame>,
  color: Annotation["color"],
  line: string,
  size: number,
  insetX: number,
  baseline: number,
) {
  if (isNonAsciiText(line)) return false;
  const { width, height, cx, cy, cos, sin } = frame;
  const x = insetX - width / 2;
  const text = createAnnotTextObject(pdfium, docHandle, "Helvetica", size, line);
  if (!text) throw textError();
  objects.push(text);
  // Only rasterize a clipped line. A compact box can fit the glyph ink
  // even when there is not enough room for all of the line spacing.
  if (baseline + size * 0.3 > height || width < size + 2 * insetX) {
    const { right, bottom } = textBounds(pdfium, text, textError);
    if (baseline - bottom > height || insetX + right > width) {
      pdfium._FPDFPageObj_Destroy(text);
      objects.pop();
      return false;
    }
  }
  if (
    !pdfium._FPDFPageObj_Transform ||
    !pdfium._FPDFPageObj_SetFillColor(text, color.r, color.g, color.b, color.a)
  )
    throw textError();
  const y = height / 2 - baseline;
  pdfium._FPDFPageObj_Transform(
    text,
    cos,
    sin,
    -sin,
    cos,
    cx + cos * x - sin * y,
    cy + sin * x + cos * y,
  );
  return true;
}

export function appendFlattenedText(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  objects: number[],
): void {
  const { kind, color, rect } = annotation;
  if (kind.type !== "freeText" || !kind.text.trim()) return;
  const frame = displayFrame(pdfium, page, pageInfo, rect);
  const { width, height, cx, cy, cos, sin } = frame;
  // Use unrounded overlay dimensions for line breaking. DeviceToPage rounds coordinates.
  const layout = layoutFreeText(kind.text, rect.width * pageInfo.width, kind.fontSize);
  const { lines, size, insetX, insetY, lineHeight } = layout;
  const pixels: string[] = [];
  // Keep each visible ASCII line searchable with its own baseline.
  for (const [index, line] of lines.entries()) {
    const top = insetY + index * lineHeight;
    if (top >= height) break;
    if (!line.trim()) continue;
    const baseline = layout.baselines[index];
    if (!appendLine(pdfium, docHandle, objects, frame, color, line, size, insetX, baseline)) {
      pixels[index] = line;
    }
  }
  if (pixels.length) {
    const image = createImageObjFromRgba(
      pdfium,
      docHandle,
      { left: 0, bottom: 0, right: width, top: height },
      rasterizeFreeText({ ...layout, lines: pixels }, width, height, color),
    );
    if (!image) throw textError();
    objects.push(image);
    if (
      !pdfium._FPDFImageObj_SetMatrix?.(
        image,
        cos * width,
        sin * width,
        -sin * height,
        cos * height,
        cx - (cos * width) / 2 + (sin * height) / 2,
        cy - (sin * width) / 2 - (cos * height) / 2,
      )
    )
      throw textError();
  }
}
