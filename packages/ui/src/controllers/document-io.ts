import {
  type DocumentInfo,
  sanitizeDisplayName,
  type VellumEngine,
  VellumError,
} from "@vellum/core";

export function buildSavedFileName(title?: string): string {
  const cleaned = title ? sanitizeDisplayName(title) : "";
  if (!cleaned) {
    return "document-edited.pdf";
  }
  const base = cleaned.replace(/\.pdf$/i, "");
  return `${base || "document"}-edited.pdf`;
}

export function downloadBlob(data: BlobPart, mimeType: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: mimeType }));
  const link = document.createElement("a");
  link.href = url;
  link.download = sanitizeDisplayName(fileName);
  link.click();
  URL.revokeObjectURL(url);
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

export function dispatchPdfSave(host: EventTarget, bytes: Uint8Array, title?: string): void {
  host.dispatchEvent(
    new CustomEvent("vellum-pdf-save", { detail: { bytes }, bubbles: true, composed: true }),
  );
  downloadBlob(new Uint8Array(bytes), "application/pdf", buildSavedFileName(title));
}

export async function runPdfSave(
  host: EventTarget,
  getBytes: () => Promise<Uint8Array>,
  title: string | undefined,
  onError: (err: unknown) => void,
): Promise<void> {
  try {
    dispatchPdfSave(host, await getBytes(), title);
  } catch (err) {
    onError(err);
  }
}

export async function runExtractPage(
  host: EventTarget,
  extract: (indices: number[]) => Promise<Uint8Array>,
  pageIndex: number,
  title: string | undefined,
  onError: (err: unknown) => void,
): Promise<void> {
  const base = (title || "document").replace(/\.pdf$/i, "");
  await runPdfSave(host, () => extract([pageIndex]), `${base}-p${pageIndex + 1}.pdf`, onError);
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
