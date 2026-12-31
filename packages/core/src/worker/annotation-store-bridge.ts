import type { Annotation, AnnotationHistoryState } from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { ImportXfdfOptions, PageInfo } from "../types.js";
import { importLegacyXfdf } from "./annotation-import-legacy.js";
import {
  fromRustAnnotation,
  type RustAnnotation,
  toRustAnnotation,
} from "./annotation-store-codec.js";
import {
  hasCustomPageGeometry,
  normalizeXfdfBodyForPageSizes,
  rotateAnnotationCoords,
  serializeAnnotationsToPdfXfdf,
} from "./annotation-store-xfdf.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

function readAndFreeString(core: VellumCoreModule, ptr: number): string {
  if (!ptr) {
    return "";
  }
  try {
    return core.UTF8ToString(ptr);
  } finally {
    core._vellum_rs_free_string(ptr);
  }
}

const STAMP_ROTATIONS = new Map<number, Map<string, number>>();

function saveStampRotation(storeHandle: number, id: string, annotation: Annotation): void {
  if (annotation.kind.type !== "stamp") return;
  let map = STAMP_ROTATIONS.get(storeHandle);
  if (annotation.kind.rotationDeg === undefined) {
    map?.delete(id);
    return;
  }
  if (!map) {
    map = new Map();
    STAMP_ROTATIONS.set(storeHandle, map);
  }
  map.set(id, annotation.kind.rotationDeg);
}

function hydrateStampRotation(storeHandle: number, annotation: Annotation): Annotation {
  if (annotation.kind.type !== "stamp" || annotation.kind.rotationDeg !== undefined) {
    return annotation;
  }
  const saved = STAMP_ROTATIONS.get(storeHandle)?.get(annotation.id);
  return saved !== undefined
    ? { ...annotation, kind: { ...annotation.kind, rotationDeg: saved } }
    : annotation;
}

export function addStoreAnnotation(
  core: VellumCoreModule,
  storeHandle: number,
  annotation: Annotation,
): string {
  const id = withWasmBuffers(core, ({ utf8 }) => {
    const jsonPtr = utf8(JSON.stringify(toRustAnnotation(annotation)), "annotation store payload");
    const idPtr = core._vellum_rs_store_add_json(storeHandle, jsonPtr);
    if (!idPtr) {
      throw new VellumError("ANNOTATION_FAILED", "Rust annotation store rejected annotation JSON.");
    }
    return readAndFreeString(core, idPtr);
  });
  saveStampRotation(storeHandle, id, annotation);
  return id;
}

export function removeStoreAnnotation(
  core: VellumCoreModule,
  storeHandle: number,
  id: string,
): boolean {
  const ok = withWasmBuffers(core, ({ utf8 }) => {
    const idPtr = utf8(id, "annotation store payload");
    return core._vellum_rs_store_remove(storeHandle, idPtr) === 1;
  });
  if (ok) STAMP_ROTATIONS.get(storeHandle)?.delete(id);
  return ok;
}

export function updateStoreAnnotation(
  core: VellumCoreModule,
  storeHandle: number,
  annotation: Annotation,
): boolean {
  const ok = withWasmBuffers(core, ({ utf8 }) => {
    const jsonPtr = utf8(JSON.stringify(toRustAnnotation(annotation)), "annotation store payload");
    const result = core._vellum_rs_store_update_json(storeHandle, jsonPtr);
    if (result < 0) {
      throw new VellumError("ANNOTATION_FAILED", "Annotation update exceeds store limits.");
    }
    return result === 1;
  });
  if (ok) saveStampRotation(storeHandle, annotation.id, annotation);
  return ok;
}

export function clearStoreAnnotations(core: VellumCoreModule, storeHandle: number): boolean {
  const ok = core._vellum_rs_store_clear(storeHandle) === 1;
  if (ok) STAMP_ROTATIONS.delete(storeHandle);
  return ok;
}

export function undoStore(core: VellumCoreModule, storeHandle: number): boolean {
  return core._vellum_rs_store_undo(storeHandle) === 1;
}

export function redoStore(core: VellumCoreModule, storeHandle: number): boolean {
  return core._vellum_rs_store_redo(storeHandle) === 1;
}

export function getStoreHistoryState(
  core: VellumCoreModule,
  storeHandle: number,
): AnnotationHistoryState {
  return {
    canUndo: core._vellum_rs_store_can_undo(storeHandle) === 1,
    canRedo: core._vellum_rs_store_can_redo(storeHandle) === 1,
  };
}

export function exportStoreJson(core: VellumCoreModule, storeHandle: number): string {
  const ptr = core._vellum_rs_store_export_json(storeHandle);
  return readAndFreeString(core, ptr);
}

export function listStoreAnnotations(core: VellumCoreModule, storeHandle: number): Annotation[] {
  const raw = exportStoreJson(core, storeHandle);
  return raw
    ? (JSON.parse(raw) as RustAnnotation[])
        .map(fromRustAnnotation)
        .map((a) => hydrateStampRotation(storeHandle, a))
    : [];
}

function listForImport(core: VellumCoreModule, storeHandle: number): Annotation[] {
  // Only a serialized empty array means no annotations. A missing export must
  // never turn a failed read into an empty replacement.
  try {
    const raw = exportStoreJson(core, storeHandle);
    return (JSON.parse(raw) as RustAnnotation[]).map(fromRustAnnotation);
  } catch {
    throw new VellumError("XFDF_IMPORT_FAILED", "Could not read annotations for XFDF import.");
  }
}

export interface XfdfImportSkippedItem {
  tag: string;
  reason: string;
}

export interface XfdfImportResult {
  count: number;
  invalidDateCount: number;
  droppedContentsCount: number;
  unsupportedTypes: Record<string, number>;
  skipped: XfdfImportSkippedItem[];
  warnings: XfdfImportSkippedItem[];
}

type ExtendedVellumCoreModule = VellumCoreModule & {
  // biome-ignore lint/style/useNamingConvention: External Rust Emscripten C ABI symbol
  _vellum_rs_store_import_xfdf_report_json?: (
    store: number,
    xfdfPtr: number,
    pageSizesJsonPtr: number,
    replace: number,
    maxPages: number,
  ) => number;
};

interface RawXfdfReportJson extends XfdfImportResult {
  ok: boolean;
  error?: string;
}

function emptyImportResult(count: number): XfdfImportResult {
  return {
    count,
    invalidDateCount: 0,
    droppedContentsCount: 0,
    unsupportedTypes: {},
    skipped: [],
    warnings: [],
  };
}

export function exportStoreXfdf(
  core: VellumCoreModule,
  storeHandle: number,
  pages: PageInfo[] = [],
): string {
  const exportWithSizes = core._vellum_rs_store_export_xfdf_with_page_sizes;
  if (!hasCustomPageGeometry(pages) && typeof exportWithSizes === "function") {
    return withWasmBuffers(core, ({ utf8 }) => {
      const sizesPtr = utf8(
        JSON.stringify(pages.map((p) => [p.width, p.height])),
        "annotation page sizes",
      );
      const ptr = exportWithSizes.call(core, storeHandle, sizesPtr);
      if (!ptr) {
        throw new VellumError("ANNOTATION_FAILED", "Failed to export annotations as XFDF.");
      }
      const xml = readAndFreeString(core, ptr);
      if (!xml.trim()) {
        throw new VellumError("ANNOTATION_FAILED", "XFDF export returned empty output.");
      }
      return xml;
    });
  }
  const xml = serializeAnnotationsToPdfXfdf(listStoreAnnotations(core, storeHandle), pages);
  if (!xml.trim()) {
    throw new VellumError("ANNOTATION_FAILED", "XFDF export returned empty output.");
  }
  return xml;
}

export function importStoreXfdfWithReport(
  core: VellumCoreModule,
  storeHandle: number,
  xfdf: string,
  pages: PageInfo[] = [],
  options?: ImportXfdfOptions,
): XfdfImportResult {
  const ext = core as ExtendedVellumCoreModule;
  const replace = options?.mode === "replace" ? 1 : 0;
  const importReport = ext._vellum_rs_store_import_xfdf_report_json;
  const importWithSizes = core._vellum_rs_store_import_xfdf_with_page_sizes;
  const normalize =
    hasCustomPageGeometry(pages) ||
    (typeof importReport !== "function" && typeof importWithSizes !== "function");
  const body = normalize ? normalizeXfdfBodyForPageSizes(xfdf, pages) : xfdf;
  if (typeof importReport === "function") {
    return withWasmBuffers(core, ({ utf8 }) => {
      const xfdfPtr = utf8(body, "annotation store payload");
      const sizes = normalize ? [] : pages.map((p) => [p.width, p.height]);
      const sizesPtr = utf8(JSON.stringify(sizes), "annotation page sizes");
      const maxPages = pages.length > 0 ? pages.length : -1;
      const ptr = importReport.call(core, storeHandle, xfdfPtr, sizesPtr, replace, maxPages);
      const raw = readAndFreeString(core, ptr);
      let parsed: RawXfdfReportJson;
      try {
        parsed = JSON.parse(raw) as RawXfdfReportJson;
      } catch {
        throw new VellumError("XFDF_IMPORT_FAILED", "Failed to parse XFDF import report.");
      }
      if (!parsed.ok) {
        throw new VellumError(
          "XFDF_IMPORT_FAILED",
          parsed.error ?? "Failed to parse or import XFDF annotations.",
        );
      }
      return {
        count: parsed.count,
        invalidDateCount: parsed.invalidDateCount ?? 0,
        droppedContentsCount: parsed.droppedContentsCount ?? 0,
        unsupportedTypes: parsed.unsupportedTypes ?? {},
        skipped: parsed.skipped ?? [],
        warnings: parsed.warnings ?? [],
      };
    });
  }
  if (typeof importWithSizes !== "function") {
    const count = importLegacyXfdf(
      core,
      storeHandle,
      body,
      !!replace,
      listForImport,
      replaceStoreAnnotationsCleanly,
    );
    return emptyImportResult(count);
  }
  return withWasmBuffers(core, ({ utf8 }) => {
    const xfdfPtr = utf8(body, "annotation store payload");
    const sizes = normalize ? [] : pages.map((p) => [p.width, p.height]);
    const sizesPtr = utf8(JSON.stringify(sizes), "annotation page sizes");
    const count = importWithSizes.call(core, storeHandle, xfdfPtr, sizesPtr, replace);
    if (count < 0) {
      throw new VellumError("XFDF_IMPORT_FAILED", "Failed to parse or import XFDF annotations.");
    }
    return emptyImportResult(count);
  });
}

export function importStoreXfdf(
  core: VellumCoreModule,
  storeHandle: number,
  xfdf: string,
  pages: PageInfo[] = [],
  options?: ImportXfdfOptions,
): number {
  return importStoreXfdfWithReport(core, storeHandle, xfdf, pages, options).count;
}

export function remapStoreAnnotationsForRotatePage(
  core: VellumCoreModule,
  storeHandle: number,
  pageIndex: number,
  deltaDegrees: 90 | 180 | 270,
): void {
  if (typeof core._vellum_rs_store_remap_rotate_page === "function") {
    core._vellum_rs_store_remap_rotate_page(storeHandle, pageIndex, deltaDegrees);
    return;
  }
  const annotations = listStoreAnnotations(core, storeHandle);
  const remapped = annotations.map((a) =>
    a.pageIndex === pageIndex ? rotateAnnotationCoords(a, deltaDegrees) : a,
  );
  replaceStoreAnnotationsCleanly(core, storeHandle, remapped);
}

function replaceStoreAnnotationsCleanly(
  core: VellumCoreModule,
  storeHandle: number,
  nextAnnotations: Annotation[],
): void {
  // Use a fresh store handle when page deletion/reordering remaps indices so
  // page operations do NOT push individual undo entries that move annotations
  // back to wrong/deleted pages (#296).
  core._vellum_rs_store_clear(storeHandle);
  for (const next of nextAnnotations) {
    addStoreAnnotation(core, storeHandle, next);
  }
}

export function remapStoreAnnotationsForDeletePage(
  core: VellumCoreModule,
  storeHandle: number,
  deletedPageIndex: number,
): void {
  if (typeof core._vellum_rs_store_remap_delete_page === "function") {
    core._vellum_rs_store_remap_delete_page(storeHandle, deletedPageIndex);
    return;
  }
  const annotations = listStoreAnnotations(core, storeHandle);
  const remapped = annotations
    .filter((a) => a.pageIndex !== deletedPageIndex)
    .map((a) => (a.pageIndex > deletedPageIndex ? { ...a, pageIndex: a.pageIndex - 1 } : a));
  replaceStoreAnnotationsCleanly(core, storeHandle, remapped);
}

export function remapStoreAnnotationsForMovePage(
  core: VellumCoreModule,
  storeHandle: number,
  fromIndex: number,
  toIndex: number,
): void {
  if (fromIndex === toIndex) {
    return;
  }
  if (typeof core._vellum_rs_store_remap_move_page === "function") {
    core._vellum_rs_store_remap_move_page(storeHandle, fromIndex, toIndex);
    return;
  }
  const annotations = listStoreAnnotations(core, storeHandle);
  const remapped = annotations.map((annot) => {
    let nextPageIndex = annot.pageIndex;
    if (annot.pageIndex === fromIndex) {
      nextPageIndex = toIndex;
    } else if (fromIndex < toIndex && annot.pageIndex > fromIndex && annot.pageIndex <= toIndex) {
      nextPageIndex = annot.pageIndex - 1;
    } else if (fromIndex > toIndex && annot.pageIndex >= toIndex && annot.pageIndex < fromIndex) {
      nextPageIndex = annot.pageIndex + 1;
    }
    return nextPageIndex !== annot.pageIndex ? { ...annot, pageIndex: nextPageIndex } : annot;
  });
  replaceStoreAnnotationsCleanly(core, storeHandle, remapped);
}
