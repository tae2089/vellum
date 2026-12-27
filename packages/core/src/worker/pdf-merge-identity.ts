import type { Annotation } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { StoreJournal } from "./annotation-history-journal.js";
import { listStoreAnnotations } from "./annotation-store-bridge.js";
import { type ImportedPdfAnnotationEntry, readAnnotString } from "./pdfium-annot-import.js";
import { setAnnotString } from "./pdfium-annot-metadata.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";

function reservedIds(runtime: PdfiumRuntime, journal: StoreJournal) {
  const { core, storeHandle } = runtime.requireStore();
  const ids = new Set(listStoreAnnotations(core, storeHandle).map((a) => a.id));
  for (const a of journal.base) ids.add(a.id);
  for (const e of [...journal.undo, ...journal.redo]) {
    switch (e.type) {
      case "add":
        ids.add(e.annotation.id);
        break;
      case "update":
        ids.add(e.previous.id);
        break;
      case "remove":
        for (const a of e.removed) ids.add(a.id);
        break;
      case "replaceAll":
        for (const a of [...e.previous, ...e.next]) ids.add(a.id);
        break;
    }
  }
  return ids;
}

// Write the new name on the imported PDF object as well. Otherwise removing
// the overlay by its fresh ID would leave the original PDFium object behind.
function rename(runtime: PdfiumRuntime, entry: ImportedPdfAnnotationEntry, id: string) {
  const { pdfium, docHandle } = runtime.requireDoc();
  const page = pdfium._FPDF_LoadPage(docHandle, entry.pageIndex);
  if (!page) throw new VellumError("PAGE_OPERATION_FAILED", "Cannot load merged annotation page.");
  try {
    const handle = pdfium._FPDFPage_GetAnnot(page, entry.annotIndex);
    if (!handle) throw new VellumError("ANNOTATION_FAILED", "Cannot open merged annotation.");
    try {
      setAnnotString(pdfium, handle, "NM", id);
      if (readAnnotString(pdfium, handle, "NM") !== id)
        throw new VellumError("ANNOTATION_FAILED", "Cannot update merged annotation name.");
    } finally {
      pdfium._FPDFPage_CloseAnnot(handle);
    }
  } finally {
    pdfium._FPDF_ClosePage(page);
  }
  entry.hasNm = true;
  entry.id = id;
}

export function isolateMergedThreads(
  runtime: PdfiumRuntime,
  journal: StoreJournal,
  added: Annotation[],
  entries: ImportedPdfAnnotationEntry[],
) {
  const reserved = reservedIds(runtime, journal);
  const byPage = new Map<number, Map<string, string>>();
  const first = new Map<string, string>();
  for (const [i, a] of added.entries()) {
    const original = a.id;
    if (reserved.has(original)) {
      let suffix = 1;
      do {
        a.id = `merged-${a.pageIndex}-${i}-${suffix++}`;
      } while (reserved.has(a.id));
      rename(runtime, entries[i], a.id);
    }
    reserved.add(a.id);
    const local = byPage.get(a.pageIndex) ?? new Map<string, string>();
    if (!local.has(original)) local.set(original, a.id);
    byPage.set(a.pageIndex, local);
    if (!first.has(original)) first.set(original, a.id);
  }
  for (const a of added) {
    if (a.inReplyTo)
      a.inReplyTo =
        byPage.get(a.pageIndex)?.get(a.inReplyTo) ?? first.get(a.inReplyTo) ?? a.inReplyTo;
  }
}
