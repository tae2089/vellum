import type {
  Annotation,
  AnnotationColor,
  AnnotationHistoryState,
  AnnotationKind,
  AnnotationPoint,
  AnnotationRect,
  AnnotationStatus,
} from "../annotation-types.js";
import { VellumError } from "../errors.js";
import type { ImportXfdfOptions, PageInfo } from "../types.js";
import { importLegacyXfdf } from "./annotation-import-legacy.js";
import {
  hasCustomPageGeometry,
  normalizeXfdfBodyForPageSizes,
  rotateAnnotationCoords,
  serializeAnnotationsToPdfXfdf,
} from "./annotation-store-xfdf.js";
import type { VellumCoreModule } from "./pdfium-types.js";
import { withWasmBuffers } from "./wasm-memory.js";

// biome-ignore-start lint/style/useNamingConvention: Rust serde AnnotationKind variant fields use snake_case
type RustAnnotationKind =
  | { type: "highlight"; quads: AnnotationRect[] }
  | { type: "underline"; quads: AnnotationRect[] }
  | { type: "strikeOut"; quads: AnnotationRect[] }
  | { type: "ink"; strokes: AnnotationPoint[][]; stroke_width: number }
  | { type: "rectangle"; stroke_width: number; fill: AnnotationColor | null }
  | { type: "freeText"; text: string; font_size: number }
  | { type: "note"; contents: string }
  | { type: "redact"; overlay_text: string | null; applied: boolean }
  | { type: "signature"; image_data_url: string | null }
  | { type: "stamp"; label: string; image_data_url?: string | null }
  | { type: "watermark"; text: string; opacity: number; rotation_deg: number }
  | { type: "arrow"; start: AnnotationPoint; end: AnnotationPoint; stroke_width: number }
  | { type: "cloud"; stroke_width: number }
  | { type: "polygon"; vertices: AnnotationPoint[]; stroke_width: number; closed?: boolean }
  | { type: "callout"; text: string; anchor: AnnotationPoint; knee: AnnotationPoint };

interface RustAnnotation {
  id: string;
  pageIndex: number;
  rect: AnnotationRect;
  color: AnnotationColor;
  author: string | null;
  createdAt: string | null;
  inReplyTo?: string | null;
  status?: AnnotationStatus | null;
  kind: RustAnnotationKind;
}
// biome-ignore-end lint/style/useNamingConvention: Rust serde AnnotationKind variant fields use snake_case

// biome-ignore-start lint/style/useNamingConvention: Rust serde AnnotationKind variant fields use snake_case
function toRustKind(kind: AnnotationKind): RustAnnotationKind {
  switch (kind.type) {
    case "ink":
      return { type: "ink", strokes: kind.strokes, stroke_width: kind.strokeWidth };
    case "rectangle":
      return { type: "rectangle", stroke_width: kind.strokeWidth, fill: kind.fill };
    case "freeText":
      return { type: "freeText", text: kind.text, font_size: kind.fontSize };
    case "redact":
      return { type: "redact", overlay_text: kind.overlayText, applied: kind.applied };
    case "signature":
      return { type: "signature", image_data_url: kind.imageDataUrl };
    case "stamp":
      return {
        type: "stamp",
        label: kind.label,
        ...(kind.imageDataUrl !== undefined ? { image_data_url: kind.imageDataUrl } : {}),
      };
    case "watermark":
      return {
        type: "watermark",
        text: kind.text,
        opacity: kind.opacity,
        rotation_deg: kind.rotationDeg,
      };
    case "arrow":
      return {
        type: "arrow",
        start: kind.start,
        end: kind.end,
        stroke_width: kind.strokeWidth,
      };
    case "cloud":
      return { type: "cloud", stroke_width: kind.strokeWidth };
    case "polygon":
      return {
        type: "polygon",
        vertices: kind.vertices,
        stroke_width: kind.strokeWidth,
        ...(kind.closed !== undefined ? { closed: kind.closed } : {}),
      };
    case "callout":
      return { type: "callout", text: kind.text, anchor: kind.anchor, knee: kind.knee };
    default:
      return kind;
  }
}
// biome-ignore-end lint/style/useNamingConvention: Rust serde AnnotationKind variant fields use snake_case

function fromRustKind(kind: RustAnnotationKind): AnnotationKind {
  switch (kind.type) {
    case "ink":
      return { type: "ink", strokes: kind.strokes, strokeWidth: kind.stroke_width };
    case "rectangle":
      return { type: "rectangle", strokeWidth: kind.stroke_width, fill: kind.fill };
    case "freeText":
      return { type: "freeText", text: kind.text, fontSize: kind.font_size };
    case "redact":
      return { type: "redact", overlayText: kind.overlay_text, applied: kind.applied };
    case "signature":
      return { type: "signature", imageDataUrl: kind.image_data_url };
    case "stamp":
      return {
        type: "stamp",
        label: kind.label,
        ...(kind.image_data_url !== undefined ? { imageDataUrl: kind.image_data_url } : {}),
      };
    case "watermark":
      return {
        type: "watermark",
        text: kind.text,
        opacity: kind.opacity,
        rotationDeg: kind.rotation_deg,
      };
    case "arrow":
      return {
        type: "arrow",
        start: kind.start,
        end: kind.end,
        strokeWidth: kind.stroke_width,
      };
    case "cloud":
      return { type: "cloud", strokeWidth: kind.stroke_width };
    case "polygon":
      return {
        type: "polygon",
        vertices: kind.vertices,
        strokeWidth: kind.stroke_width,
        ...(kind.closed !== undefined ? { closed: kind.closed } : {}),
      };
    case "callout":
      return { type: "callout", text: kind.text, anchor: kind.anchor, knee: kind.knee };
    default:
      return kind;
  }
}

function toRustAnnotation(annotation: Annotation): RustAnnotation {
  return { ...annotation, kind: toRustKind(annotation.kind) };
}

function fromRustAnnotation(annotation: RustAnnotation): Annotation {
  return { ...annotation, kind: fromRustKind(annotation.kind) };
}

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

export function addStoreAnnotation(
  core: VellumCoreModule,
  storeHandle: number,
  annotation: Annotation,
): string {
  return withWasmBuffers(core, ({ utf8 }) => {
    const jsonPtr = utf8(JSON.stringify(toRustAnnotation(annotation)), "annotation store payload");
    const idPtr = core._vellum_rs_store_add_json(storeHandle, jsonPtr);
    if (!idPtr) {
      throw new VellumError("ANNOTATION_FAILED", "Rust annotation store rejected annotation JSON.");
    }
    return readAndFreeString(core, idPtr);
  });
}

export function removeStoreAnnotation(
  core: VellumCoreModule,
  storeHandle: number,
  id: string,
): boolean {
  return withWasmBuffers(core, ({ utf8 }) => {
    const idPtr = utf8(id, "annotation store payload");
    return core._vellum_rs_store_remove(storeHandle, idPtr) === 1;
  });
}

export function updateStoreAnnotation(
  core: VellumCoreModule,
  storeHandle: number,
  annotation: Annotation,
): boolean {
  return withWasmBuffers(core, ({ utf8 }) => {
    const jsonPtr = utf8(JSON.stringify(toRustAnnotation(annotation)), "annotation store payload");
    const result = core._vellum_rs_store_update_json(storeHandle, jsonPtr);
    if (result < 0) {
      throw new VellumError("ANNOTATION_FAILED", "Annotation update exceeds store limits.");
    }
    return result === 1;
  });
}

export function clearStoreAnnotations(core: VellumCoreModule, storeHandle: number): boolean {
  return core._vellum_rs_store_clear(storeHandle) === 1;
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
  return raw ? (JSON.parse(raw) as RustAnnotation[]).map(fromRustAnnotation) : [];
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
      return readAndFreeString(core, ptr);
    });
  }
  return serializeAnnotationsToPdfXfdf(listStoreAnnotations(core, storeHandle), pages);
}

export function importStoreXfdf(
  core: VellumCoreModule,
  storeHandle: number,
  xfdf: string,
  pages: PageInfo[] = [],
  options?: ImportXfdfOptions,
): number {
  const replace = options?.mode === "replace" ? 1 : 0;
  const importWithSizes = core._vellum_rs_store_import_xfdf_with_page_sizes;
  const normalize = hasCustomPageGeometry(pages) || typeof importWithSizes !== "function";
  const body = normalize ? normalizeXfdfBodyForPageSizes(xfdf, pages) : xfdf;
  if (typeof importWithSizes !== "function") {
    return importLegacyXfdf(
      core,
      storeHandle,
      body,
      !!replace,
      listForImport,
      replaceStoreAnnotationsCleanly,
    );
  }

  // Custom page geometry is normalized above. Still use a single Rust command
  // to validate the full change before touching the document or its history.
  return withWasmBuffers(core, ({ utf8 }) => {
    const xfdfPtr = utf8(body, "annotation store payload");
    const sizes = normalize ? [] : pages.map((p) => [p.width, p.height]);
    const sizesPtr = utf8(JSON.stringify(sizes), "annotation page sizes");
    const count = importWithSizes.call(core, storeHandle, xfdfPtr, sizesPtr, replace);
    if (count < 0) {
      throw new VellumError("XFDF_IMPORT_FAILED", "Failed to parse or import XFDF annotations.");
    }
    return count;
  });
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
