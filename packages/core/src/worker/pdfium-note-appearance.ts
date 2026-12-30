import { stickyNoteIconGeometry } from "../annotation-note-icon.js";
import type { Annotation, AnnotationColor, AnnotationPoint } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { pdfDecimal } from "../pdf-number-format.js";
import type { PageInfo } from "../types.js";
import { setAnnotString } from "./pdfium-annot-metadata.js";
import { readAnnotString } from "./pdfium-annot-read.js";
import { displayFrame } from "./pdfium-display-frame.js";
import type { PdfiumModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

const NOTE_COLOR_KEY = "VellumNoteColor";

function operands(values: readonly number[]): string {
  return values.map(pdfDecimal).join(" ");
}

function noteAppearance(frame: ReturnType<typeof displayFrame>, color: AnnotationColor): string {
  const { width, height, cx, cy, cos, sin } = frame;
  const icon = stickyNoteIconGeometry(width, height);
  const stroke = Math.min(icon.strokeWidth, width / 2, height / 2);
  // SetAP uses the absolute annotation rectangle as its Form BBox. Inset the paths
  // by half a stroke, then turn display coordinates into the page's user space.
  const path = (points: readonly AnnotationPoint[]) =>
    points
      .map(({ x, y }, i) => {
        const px = (x / width - 0.5) * (width - stroke);
        const py = (0.5 - y / height) * (height - stroke);
        return `${operands([px, py])} ${i === 0 ? "m" : "l"}`;
      })
      .join("\n");
  const outline = `${path(icon.outline)}\nh`;
  return [
    "q",
    `${operands([cos, sin, -sin, cos, cx, cy])} cm`,
    `${operands(icon.fillColor.map((channel) => channel / 255))} rg`,
    outline,
    "f",
    // PDFium's SetAP provides /GS for the annotation opacity. The note paper is opaque.
    color.a < 255 ? "/GS gs" : "",
    `${operands([color.r / 255, color.g / 255, color.b / 255])} RG`,
    `${pdfDecimal(stroke)} w`,
    "1 j",
    outline,
    ...icon.details.map(path),
    "S",
    "Q",
  ].join("\n");
}

/** PDFium cannot attach page objects to a /Text annotation, but accepts its normal AP stream. */
export function writePdfNoteAppearance(
  pdfium: PdfiumModule,
  page: number,
  annot: number,
  pageInfo: PageInfo,
  annotation: Annotation,
): void {
  const { rect, color } = annotation;
  if (!(rect.width > 0 && rect.height > 0)) return;
  // An empty normal appearance keeps a reply in the PDF without drawing a second icon.
  const content = annotation.inReplyTo
    ? "q\nQ"
    : noteAppearance(displayFrame(pdfium, page, pageInfo, rect), color);
  const ok = withWasmBuffers(pdfium, ({ utf16 }) =>
    pdfium._FPDFAnnot_SetAP?.(annot, 0, utf16(content, "PDF note appearance")),
  );
  if (!ok) throw new VellumError("PAGE_OPERATION_FAILED", "Failed to write PDF note appearance.");
  // PDFium will no longer return the dictionary color through GetColor once AP is set.
  setAnnotString(pdfium, annot, NOTE_COLOR_KEY, [color.r, color.g, color.b, color.a].join(" "));
}

export function readPdfNoteColor(pdfium: PdfiumModule, annot: number): AnnotationColor | null {
  const channels = readAnnotString(pdfium, annot, NOTE_COLOR_KEY, 15).split(" ");
  if (channels.length !== 4 || channels.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const [r, g, b, a] = channels.map(Number);
  return r <= 255 && g <= 255 && b <= 255 && a <= 255 ? { r, g, b, a } : null;
}
