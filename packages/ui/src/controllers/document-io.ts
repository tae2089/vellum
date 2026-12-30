import {
  DEFAULT_DISPLAY_NAME_MAX_LENGTH,
  type DocumentInfo,
  sanitizeDisplayName,
  splitFileNameExtension,
  type VellumEngine,
  VellumError,
} from "@vellum-sdk/core";
import { triggerBlobDownload } from "./blob-download.js";

function buildPdfDownloadName(title: string | undefined, suffix: string): string {
  const { fullName } = splitFileNameExtension(title ?? "");
  const base = fullName.replace(/\.pdf$/i, "");
  return sanitizeDisplayName(base, DEFAULT_DISPLAY_NAME_MAX_LENGTH - suffix.length) + suffix;
}

export function buildSavedFileName(title?: string): string {
  return buildPdfDownloadName(title, "-edited.pdf");
}

export function downloadBlob(data: BlobPart, mimeType: string, fileName: string): void {
  triggerBlobDownload(new Blob([data], { type: mimeType }), sanitizeDisplayName(fileName));
}

export function takeSelectedFile(event: Event): File | null {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = "";
  return file;
}

export function dispatchXfdfExport(host: EventTarget, xfdf: string): void {
  host.dispatchEvent(
    new CustomEvent("vellum-xfdf-export", { detail: { xfdf }, bubbles: true, composed: true }),
  );
  downloadBlob(xfdf, "application/vnd.adobe.xfdf", "annotations.xfdf");
}

type PdfCopy = "edited" | "flattened" | "encrypted" | { pageIndex: number };

// A workspace snapshot and its mirrors share the receipt for exactly one
// document revision. Editing either pane detaches it on the next lookup.
export type DownloadState = { unsaved: boolean };
const downloads = new WeakMap<
  VellumEngine,
  { generation?: number; revision: number; state: DownloadState }
>();

export function restoreDownloadState(engine: VellumEngine, state: DownloadState): void {
  downloads.set(engine, {
    generation: engine.getDocumentGeneration?.(),
    revision: engine.getEditRevision(),
    state,
  });
}

export function downloadState(engine: VellumEngine): DownloadState {
  const saved = downloads.get(engine);
  const revision = engine.getEditRevision();
  if (saved && saved.generation === engine.getDocumentGeneration?.() && saved.revision === revision)
    return saved.state;
  const state = { unsaved: revision !== engine.getOpeningRevision?.() };
  restoreDownloadState(engine, state);
  return state;
}

export function hasFileEdits(engine: VellumEngine) {
  return !!engine.getPendingEdits() || downloadState(engine).unsaved;
}
interface DownloadContext {
  getEngine?(): VellumEngine;
  host: EventTarget & { genericDownloadNames?: boolean };
  getViewerState(): { document?: { title?: string } | null };
}

function copyName(title: string | undefined, copy: PdfCopy): string {
  if (typeof copy === "string") return buildSavedFileName(title);
  return buildPdfDownloadName(title, `-p${copy.pageIndex + 1}-edited.pdf`);
}

export async function runPdfSave(
  ctx: DownloadContext,
  getBytes: () => Promise<Uint8Array>,
  copy: PdfCopy,
  onError: (err: unknown) => void,
  genericAtClick = false,
): Promise<void> {
  try {
    // Use the original document's title only if both ends of the save allow it.
    const generic = genericAtClick || ctx.host.genericDownloadNames;
    const title = generic ? undefined : ctx.getViewerState()?.document?.title;
    const engine = copy === "edited" ? ctx.getEngine?.() : undefined;
    const snapshot =
      engine?.getEditRevision && !engine.getPendingEdits?.()
        ? { generation: engine.getDocumentGeneration?.(), revision: engine.getEditRevision() }
        : undefined;
    const bytes = await getBytes();
    ctx.host.dispatchEvent(
      new CustomEvent("vellum-pdf-save", { detail: { bytes }, bubbles: true, composed: true }),
    );
    const fileName =
      generic || ctx.host.genericDownloadNames
        ? typeof copy === "string"
          ? `${copy}.pdf`
          : "extracted.pdf"
        : copyName(title, copy);
    downloadBlob(new Uint8Array(bytes), "application/pdf", fileName);
    if (
      engine &&
      snapshot &&
      snapshot.generation === engine.getDocumentGeneration?.() &&
      snapshot.revision === engine.getEditRevision() &&
      !engine.getPendingEdits?.()
    )
      downloadState(engine).unsaved = false;
  } catch (err) {
    onError(err);
  }
}

// A native file chooser can outlive a document replacement and a Lit rerender.
const targets = new WeakMap<HTMLInputElement, WeakRef<DocumentInfo>>();

export function pickViewerFile(
  root: DocumentFragment | HTMLElement,
  selector: string,
  engine: VellumEngine,
) {
  const input = root.querySelector<HTMLInputElement>(selector);
  if (!input) return;
  if (selector !== "#file-picker") {
    const { document, loading } = engine.getState();
    if (!document || loading) return;
    targets.set(input, new WeakRef(document));
  }
  input.click();
}

interface EditTarget {
  engine: VellumEngine;
  emitError(error: unknown): void;
}

function currentTarget(host: EditTarget, target: DocumentInfo | null | undefined) {
  const state = host.engine.getState();
  if (target && state.loaded && state.document === target) return !state.loading;
  host.emitError(
    new VellumError("PAGE_OPERATION_FAILED", "File discarded: active document changed."),
  );
  return false;
}

export function takeEditFile(event: Event, host: EditTarget) {
  const input = event.target as HTMLInputElement;
  const target = targets.get(input);
  targets.delete(input);
  const file = takeSelectedFile(event);
  if (!file || (target && !currentTarget(host, target.deref()))) return null;
  return file;
}

export function readSelectedTextFile(
  event: Event,
  host: EditTarget,
  onText: (text: string) => unknown,
): void {
  const file = takeEditFile(event, host);
  if (!file) return;
  const target = host.engine.getState().document;
  void file
    .text()
    .then((text) => {
      if (currentTarget(host, target)) return onText(text);
    })
    .catch((error) => host.emitError(error));
}
