import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import { ensureJournal } from "./annotation-history-journal.js";
import { toRustAnnotation } from "./annotation-store-codec.js";
import { isolateMergedThreads } from "./pdf-merge-identity.js";
import { borderStyleReader } from "./pdfium-annot-border.js";
import type { ImportedPdfAnnotationEntry } from "./pdfium-annot-import.js";
import {
  getImportedPdfAnnotations,
  MAX_IMPORTED_ANNOTATIONS,
  readPageAnnotations,
  restoreImportedPdfAnnotations,
} from "./pdfium-annot-sync.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import { withWasmBuffers } from "./wasm-memory.js";

// Read only the newly appended pages, after the final PDFium reload. Existing
// pages can contain unsaved changes that are only present in the Rust store.
export function appendMergedAnnotations(runtime: PdfiumRuntime, first: number) {
  const { pdfium, docHandle, pages } = runtime.requireDoc();
  const added: Annotation[] = [];
  const entries: ImportedPdfAnnotationEntry[] = [];
  const borderStyle = borderStyleReader(pdfium, docHandle, () =>
    pdfium.HEAPU8.slice(runtime.docBytesPtr, runtime.docBytesPtr + runtime.docBytesLength),
  );
  for (const info of pages.slice(first)) {
    const page = pdfium._FPDF_LoadPage(docHandle, info.pageIndex);
    if (!page) throw new VellumError("PAGE_OPERATION_FAILED", "Failed to read merged page.");
    try {
      const batch = readPageAnnotations(
        pdfium,
        page,
        info,
        MAX_IMPORTED_ANNOTATIONS + 1 - added.length,
        borderStyle,
      );
      added.push(...batch.annotations);
      entries.push(...batch.entries);
      if (added.length > MAX_IMPORTED_ANNOTATIONS)
        throw new VellumError("ANNOTATION_FAILED", "Merged annotations exceed the store limit.");
    } finally {
      pdfium._FPDF_ClosePage(page);
    }
  }
  if (!added.length) return;
  const { core, storeHandle } = runtime.requireStore();
  const journal = ensureJournal(core, storeHandle);
  isolateMergedThreads(runtime, journal, added, entries);
  const tracker = getImportedPdfAnnotations(storeHandle) ?? {
    entries: new Map(),
    pagesChanged: false,
  };
  const payload = JSON.stringify({ annotations: added.map(toRustAnnotation) });
  const ok = withWasmBuffers(core, ({ utf8 }) =>
    core._vellum_rs_store_append_pages?.(storeHandle, utf8(payload, "merged annotations")),
  );
  if (!ok) throw new VellumError("ANNOTATION_FAILED", "Failed to append imported PDF annotations.");
  journal.base.push(...added);
  for (const cmd of [...journal.undo, ...journal.redo]) {
    if (cmd.type === "replaceAll") {
      cmd.previous.push(...added);
      cmd.next.push(...added);
    }
  }
  for (const entry of entries) tracker.entries.set(entry.id, entry);
  restoreImportedPdfAnnotations(storeHandle, tracker);
}
