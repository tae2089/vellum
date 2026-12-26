import {
  type DocumentSource,
  formatDiagnosticSummary,
  formatErrorMessage,
  getMessages,
  sanitizeDisplayName,
  toVellumError,
  type VellumErrorCode,
  type VellumLocale,
} from "@vellum/core";

export interface LoadFailure {
  name: string;
  empty: boolean;
  tooLarge?: boolean;
  cancelled?: boolean;
  code: VellumErrorCode;
}

function fileLabel(source: DocumentSource): string {
  if (typeof File !== "undefined" && source instanceof File) return source.name;
  if (typeof source === "string" || source instanceof URL) {
    try {
      const url = new URL(source, "https://example.invalid/");
      if (!["http:", "https:", "file:"].includes(url.protocol)) return "document";
      const name = url.pathname.split("/").pop();
      return name ? decodeURIComponent(name) : "document";
    } catch {
      return "document";
    }
  }
  if ("fileName" in source && typeof source.fileName === "string") return source.fileName;
  return "document";
}

/** Keep only a safe label and a size flag. A Worker may detach a buffer during load. */
export function describeLoadSource(source: DocumentSource): Pick<LoadFailure, "name" | "empty"> {
  const empty =
    source instanceof Blob
      ? source.size === 0
      : typeof source !== "string" && "byteLength" in source && source.byteLength === 0;
  return { name: sanitizeDisplayName(fileLabel(source)), empty };
}

export function loadFailureReason(err: unknown): Pick<LoadFailure, "code" | "tooLarge"> {
  const { code, details } = toVellumError(err);
  return {
    code,
    tooLarge: code === "FETCH_FAILED" && typeof details?.maxDocumentBytes === "number",
  };
}

export function viewerErrorDetail(err: unknown) {
  const { message, code } = toVellumError(err);
  return { message, code };
}

/** Keep a diagnostic on the originating element. Only the legacy event carries raw text. */
export function dispatchViewerError(host: EventTarget, locale: VellumLocale, error: unknown): void {
  const summary = formatDiagnosticSummary(error, locale === "ko" ? "ko" : "en", formatErrorMessage);
  host.dispatchEvent(new CustomEvent("viewer-diagnostic", { detail: Object.freeze(summary) }));
  host.dispatchEvent(
    new CustomEvent("viewer-error", {
      detail: viewerErrorDetail(error),
      bubbles: true,
      composed: true,
    }),
  );
}

/** Recompute the visible reason on locale changes without storing the original source or error. */
export function formatLoadErrorNotice(
  locale: VellumLocale,
  failure: LoadFailure | null,
): string | null {
  if (!failure) return null;
  const code = failure.code === "UNKNOWN" ? "DOCUMENT_OPEN_FAILED" : failure.code;
  const ui = getMessages(locale).ui;
  let reason = formatErrorMessage(code, locale);
  if (failure.tooLarge) reason = ui.fileTooLarge;
  if (failure.empty) reason = ui.emptyFile;
  if (failure.cancelled) reason = ui.fileReadCancelled;
  return `${failure.name} — ${reason}`;
}
