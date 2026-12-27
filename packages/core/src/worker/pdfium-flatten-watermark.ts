import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { PageInfo } from "../types.js";
import { createImageObjFromRgba, isNonAsciiText } from "./pdfium-annot-appearance.js";
import { createAnnotTextObject, type VisualAnnotPdfiumModule } from "./pdfium-annot-visuals.js";
import { displayFrame, textBounds } from "./pdfium-display-frame.js";

const fullPage = { x: 0, y: 0, width: 1, height: 1 };

function watermarkError() {
  return new VellumError("PAGE_OPERATION_FAILED", "Failed to flatten the PDF watermark.");
}

// Paint one unrotated line. Rotate the image in PDF space so neither the page's
// orientation nor a rotated bounding square can stretch or clip the glyphs.
function rasterize(
  text: string,
  color: Annotation["color"],
  fontSize: number,
  alpha: number,
  diagonal: number,
) {
  if (typeof OffscreenCanvas === "undefined") throw watermarkError();
  const canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw watermarkError();
  const font = `700 ${fontSize * 2}px Helvetica, Arial, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif`;
  ctx.font = font;
  const {
    actualBoundingBoxLeft: left,
    actualBoundingBoxRight: right,
    actualBoundingBoxAscent: ascent,
    actualBoundingBoxDescent: descent,
  } = ctx.measureText(text);
  if (!(left + right > 0 && ascent + descent > 0)) throw watermarkError();
  // Nothing farther from the center than half the page diagonal can appear.
  const width = Math.min(left + right, diagonal * 2) + 8;
  const height = ascent + descent + 8;
  const scale = Math.min(1, 2048 / Math.max(width, height));
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  ctx.font = font;
  ctx.fillStyle = `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha / 255})`;
  ctx.setTransform(scale, 0, 0, scale, canvas.width / 2, canvas.height / 2);
  ctx.fillText(text, (left - right) / 2, (ascent - descent) / 2);
  return {
    pixels: ctx.getImageData(0, 0, canvas.width, canvas.height),
    width: canvas.width / (2 * scale),
    height: canvas.height / (2 * scale),
  };
}

/** Page-space watermarks, independent of a legacy annotation's nominal rectangle. */
export function appendFlattenedWatermark(
  pdfium: VisualAnnotPdfiumModule,
  docHandle: number,
  page: number,
  pageInfo: PageInfo,
  annotation: Annotation,
  objects: number[],
): void {
  const { kind, color } = annotation;
  if (kind.type !== "watermark" || !kind.text.trim()) return;
  const label = kind.text.trim().replace(/[ \t\r\n]+/g, " ");
  const frame = displayFrame(pdfium, page, pageInfo, fullPage);
  // The CSS angle increases clockwise. In PDF coordinates display-right is
  // already rotated for /Rotate, and positive angles run counterclockwise.
  const angle = Math.atan2(frame.sin, frame.cos) - (kind.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tx = (x: number, y: number) => frame.cx - cos * x + sin * y;
  const ty = (x: number, y: number) => frame.cy - sin * x - cos * y;
  const fontSize = Math.max(24, Math.min(72, Math.min(frame.width, frame.height) * 0.08));
  const alpha = Math.round(255 * Math.max(0.05, Math.min(1, kind.opacity)));
  if (isNonAsciiText(label)) {
    const { pixels, width, height } = rasterize(
      label,
      color,
      fontSize,
      alpha,
      Math.hypot(frame.width, frame.height),
    );
    const image = createImageObjFromRgba(
      pdfium,
      docHandle,
      { left: 0, bottom: 0, right: width, top: height },
      { width: pixels.width, height: pixels.height, rgba: pixels.data },
    );
    if (!image) throw watermarkError();
    objects.push(image);
    if (
      !pdfium._FPDFImageObj_SetMatrix?.(
        image,
        cos * width,
        sin * width,
        -sin * height,
        cos * height,
        tx(width / 2, height / 2),
        ty(width / 2, height / 2),
      )
    )
      throw watermarkError();
    return;
  }
  const text = createAnnotTextObject(pdfium, docHandle, "Helvetica-Bold", fontSize, label);
  if (!text) throw watermarkError();
  objects.push(text);
  if (
    !pdfium._FPDFPageObj_Transform ||
    !pdfium._FPDFPageObj_SetFillColor(text, color.r, color.g, color.b, alpha)
  )
    throw watermarkError();
  const { left, bottom, right, top } = textBounds(pdfium, text, watermarkError);
  const x = (left + right) / 2;
  const y = (bottom + top) / 2;
  pdfium._FPDFPageObj_Transform(text, cos, sin, -sin, cos, tx(x, y), ty(x, y));
}
