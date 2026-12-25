import { sanitizeDisplayName } from "@vellum/core";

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

export function readSelectedTextFile(
  event: Event,
  onText: (text: string) => unknown,
  onError: (err: unknown) => void,
): void {
  const file = takeSelectedFile(event);
  if (!file) return;
  void file
    .text()
    .then((text) => onText(text))
    .catch(onError);
}
