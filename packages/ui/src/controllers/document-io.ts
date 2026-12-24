export function buildSavedFileName(title?: string): string {
  const cleaned = title?.trim();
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
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function takeSelectedFile(event: Event): File | null {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0] ?? null;
  input.value = "";
  return file;
}
