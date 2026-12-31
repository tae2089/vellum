import {
  type DocumentInfo,
  formatErrorMessage,
  type VellumEngine,
  VellumError,
  type VellumErrorCode,
  type VellumLocale,
} from "@vellum-sdk/core";
import { dispatchViewerError } from "./load-failure.js";

export interface RenderHost extends EventTarget {
  locale: VellumLocale;
  isConnected: boolean;
  requestUpdate(): void;
}

/** One failed Worker can interrupt many visible slots and thumbnails at once. */
export class ViewportInterruption {
  private readonly reported = new WeakSet<VellumError>();
  private readonly hwpStopReported = new WeakSet<DocumentInfo>();
  private failure?: { doc: DocumentInfo; code: VellumErrorCode };

  constructor(private readonly host?: RenderHost) {}

  forDocument(engine: VellumEngine) {
    const current = engine.getState?.().document;
    return (error: unknown) => {
      if (current && current === engine.getState().document) this.report(engine, error);
    };
  }

  reportState(engine: VellumEngine, code: VellumErrorCode) {
    if (code === "PDF_WORKER_ABORTED" || code === "PDF_WORKER_ABORTED_UNSAVED")
      this.report(engine, new VellumError(code, formatErrorMessage(code, this.host?.locale)));
  }

  report(engine: VellumEngine, error: unknown, showBanner = true): boolean {
    if (!this.host?.isConnected || !(error instanceof VellumError)) return false;
    const { code } = error;
    if (
      code !== "HWP_REQUEST_TIMEOUT" &&
      code !== "HWP_REOPEN_REQUIRED" &&
      code !== "PDF_WORKER_ABORTED" &&
      code !== "PDF_WORKER_ABORTED_UNSAVED"
    )
      return false;
    const { document: doc, loading } = engine.getState();
    if (!doc || loading) return true;
    if (this.failure?.doc === doc && code === "PDF_WORKER_ABORTED") return true;
    if (showBanner) {
      if (this.failure?.doc === doc) return true;
      this.failure = { doc, code };
      this.host.requestUpdate();
    }
    // Search also reports through its own status region. All requests stopped
    // together receive the same error, even if callbacks run in different turns.
    // A stopped HWP Worker then rejects every later request with a new error, so
    // the redraw after a failed search only adds the banner.
    const repeated = showBanner && code === "HWP_REOPEN_REQUIRED" && this.hwpStopReported.has(doc);
    if (!this.reported.has(error) && !repeated) {
      this.reported.add(error);
      if (code === "HWP_REOPEN_REQUIRED" || code === "HWP_REQUEST_TIMEOUT")
        this.hwpStopReported.add(doc);
      dispatchViewerError(
        this.host,
        this.host.locale,
        new VellumError(code, formatErrorMessage(code, this.host.locale)),
      );
    }
    return true;
  }

  notice(doc?: DocumentInfo | null): string | undefined {
    if (!this.failure || this.failure.doc !== doc) return;
    return formatErrorMessage(this.failure.code, this.host?.locale);
  }

  reset() {
    this.failure = undefined;
  }
}
