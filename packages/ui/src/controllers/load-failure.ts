import {
  type DocumentSource,
  formatDiagnosticSummary,
  formatErrorMessage,
  getMessages,
  sanitizeDisplayName,
  toVellumError,
  type VellumEngine,
  VellumError,
  type VellumErrorCode,
  type VellumLocale,
} from "@vellum-sdk/core";

export interface LoadFailure {
  name: string;
  empty: boolean;
  tooLarge?: boolean;
  incompleteDicomPixels?: boolean;
  imageTooLarge?: boolean;
  cancelled?: boolean;
  /** Set when the open document was kept and only the added file failed. */
  operation?: "merge";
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

export function loadFailureReason(
  err: unknown,
): Pick<LoadFailure, "code" | "tooLarge" | "incompleteDicomPixels" | "imageTooLarge"> {
  const { code, details } = toVellumError(err);
  const overLimit = code === "DOCUMENT_OPEN_FAILED" && typeof details?.limit === "number";
  return {
    code: overLimit ? "OFFICE_FALLBACK_LIMIT" : code,
    incompleteDicomPixels:
      code === "DOCUMENT_OPEN_FAILED" && details?.reason === "DICOM_PIXELS_INCOMPLETE",
    imageTooLarge: code === "RENDER_FAILED" && details?.reason === "IMAGE_TOO_LARGE",
    tooLarge: code === "FETCH_FAILED" && typeof details?.maxDocumentBytes === "number",
  };
}

export function viewerErrorDetail(err: unknown) {
  const { message, code } = toVellumError(err);
  return { message, code };
}

export function isWorkerAbortedCode(code: VellumErrorCode | string | null | undefined): boolean {
  return code === "PDF_WORKER_ABORTED" || code === "PDF_WORKER_ABORTED_UNSAVED";
}

export function isAllowBreakingSignaturesError(err: unknown): boolean {
  return (
    err instanceof VellumError &&
    err.code === "PAGE_OPERATION_FAILED" &&
    err.details?.requiresAllowBreakingSignatures === "true"
  );
}

/** The active document already published its interruption before pending operations rejected.
 * Candidate document load failures are independent and call dispatchViewerError directly.
 */
export function dispatchOperationError(
  host: EventTarget & { locale: VellumLocale; getEngine(): VellumEngine },
  error: unknown,
): void {
  if (error instanceof VellumError && error.code === "PDF_WORKER_ABORTED") {
    if (isWorkerAbortedCode(host.getEngine().getState().errorCode)) return;
  }
  dispatchViewerError(host, host.locale, error);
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
  if (failure.incompleteDicomPixels) reason = ui.incompleteDicomPixels ?? reason;
  if (failure.imageTooLarge) reason = ui.imageTooLarge ?? reason;
  if (failure.tooLarge) reason = ui.fileTooLarge;
  if (failure.empty) reason = ui.emptyFile;
  if (failure.cancelled) reason = ui.fileReadCancelled;
  return `${failure.name} — ${reason}`;
}

export function formatLoadErrorTitle(locale: VellumLocale, failure: LoadFailure | null): string {
  const ui = getMessages(locale).ui;
  return (failure?.operation === "merge" && ui.mergeFileFailed) || ui.openFileFailed;
}

/** The parts of the failure banner. */
export interface LoadErrorText {
  loadErrorNotice: string | null;
  loadErrorTitle: string;
}

export type LoadErrorProps = Partial<LoadErrorText>;

/** Recomputed when the locale changes. */
export function describeLoadError(
  locale: VellumLocale,
  failure: LoadFailure | null,
): LoadErrorText {
  return {
    loadErrorNotice: formatLoadErrorNotice(locale, failure),
    loadErrorTitle: formatLoadErrorTitle(locale, failure),
  };
}
