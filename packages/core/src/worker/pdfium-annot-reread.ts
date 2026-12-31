import type { Annotation } from "../annotation-types.js";
import { patchHistoryBase } from "./annotation-history-journal.js";
import { listStoreAnnotations, updateStoreAnnotation } from "./annotation-store-bridge.js";
import { type ApplyBorderStyle, borderStyleReader } from "./pdfium-annot-border.js";
import { hasUnreadColor } from "./pdfium-annot-import.js";
import { readAnnotInteriorColor, readAnnotStrokeWidth } from "./pdfium-annot-read.js";
import { getImportedPdfAnnotations } from "./pdfium-annot-sync.js";
import { refreshOriginalShapes, uneditedShapes } from "./pdfium-annot-untouched.js";
import type { PdfiumModule, VellumCoreModule } from "./pdfium-types.js";

interface Loaded {
  pdfium: PdfiumModule;
  docHandle: number;
  pages: ReadonlyArray<{ pageIndex: number; width: number }>;
}

/** Whether the mark still says what PDFium itself reports for it, so nobody has changed it. */
function untouched(pdfium: PdfiumModule, annot: number, kind: Annotation["kind"]): boolean {
  if (!("strokeWidth" in kind)) return false;
  if (kind.strokeWidth !== readAnnotStrokeWidth(pdfium, annot)) return false;
  if (kind.type !== "rectangle") return true;
  return JSON.stringify(kind.fill) === JSON.stringify(readAnnotInteriorColor(pdfium, annot));
}

/** The mark with what its dictionary says, except for what somebody has changed since. */
function reread(
  pdfium: PdfiumModule,
  annot: number,
  mark: Annotation,
  pageWidth: number,
  apply: ApplyBorderStyle,
): Annotation {
  const kind = { ...mark.kind };
  if (untouched(pdfium, annot, mark.kind)) apply(annot, kind, pageWidth);
  const color = hasUnreadColor(pdfium, annot, mark.color) ? apply.color(annot) : null;
  return { ...mark, kind, color: color ?? mark.color } as Annotation;
}

/**
 * A progressive open imports marks before the file's bytes are there, so `/BS` widths, empty
 * `/IC` arrays and the `/C` of marks with an appearance stream are unknown. With the whole file loaded they are read once more (#3475). Marks
 * edited since, and marks that cannot be matched, are left as they are.
 */
export function rereadImportedMarks(
  { pdfium, docHandle, pages }: Loaded,
  { core, storeHandle }: { core: VellumCoreModule; storeHandle: number },
  bytes: Uint8Array,
): void {
  const tracker = getImportedPdfAnnotations(storeHandle);
  if (!tracker?.entries.size) return;
  const apply = borderStyleReader(pdfium, docHandle, () => bytes);
  const marks = new Map(listStoreAnnotations(core, storeHandle).map((mark) => [mark.id, mark]));
  const unedited = uneditedShapes(marks.values(), tracker);
  for (const entry of tracker.entries.values()) {
    const mark = marks.get(entry.id);
    const info = pages.find((page) => page.pageIndex === entry.pageIndex);
    if (!mark || !info) continue;
    const page = pdfium._FPDF_LoadPage(docHandle, entry.pageIndex);
    if (!page) continue;
    const annot = pdfium._FPDFPage_GetAnnot(page, entry.annotIndex);
    try {
      if (!annot) continue;
      const read = reread(pdfium, annot, mark, info.width, apply);
      if (JSON.stringify(read) === JSON.stringify(mark)) continue;
      updateStoreAnnotation(core, storeHandle, read);
      patchHistoryBase(storeHandle, read);
    } finally {
      if (annot) pdfium._FPDFPage_CloseAnnot(annot);
      pdfium._FPDF_ClosePage(page);
    }
  }
  refreshOriginalShapes(core, storeHandle, tracker, unedited);
}

/** `rereadImportedMarks` for the runtime that just loaded the whole file. */
export function rereadRuntimeMarks(
  runtime: {
    requireDoc(): Loaded;
    requireStore(): { core: VellumCoreModule; storeHandle: number };
  },
  bytes: Uint8Array,
): void {
  try {
    rereadImportedMarks(runtime.requireDoc(), runtime.requireStore(), bytes);
  } catch {
    // The document is loaded; its marks keep what PDFium reported.
  }
}
