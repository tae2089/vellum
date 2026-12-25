import { VellumError } from "../errors.js";
import { createPdfiumAvailSession } from "./pdfium-avail.js";
import {
  type ProgressiveOpenParams,
  ProgressivePdfSession,
  type ProgressivePdfStats,
} from "./pdfium-progressive.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

const MATERIALIZE_OPS = new Set<WorkerRequest["type"]>([
  "search",
  "extractPages",
  "getPageLinks",
  "getTextObjects",
  "replaceTextObject",
  "setLayerVisibility",
  "deletePage",
  "rotatePage",
  "movePage",
  "mergeDocument",
  "saveDocument",
  "applyRedactions",
  "verifySignatures",
  "validateCompliance",
  "optimizeDocument",
  "convertToPdfA2b",
  "getFormFields",
  "setFormFieldValue",
]);

export class WorkerProgressiveController {
  private session: ProgressivePdfSession | null = null;
  private openEpoch = 0;

  getStats(): ProgressivePdfStats | null {
    return this.session ? this.session.getStats() : null;
  }

  hasActiveSession(): boolean {
    return this.session !== null;
  }

  bumpOpenEpoch(): number {
    this.openEpoch += 1;
    return this.openEpoch;
  }

  async maybeMaterialize(runtime: PdfiumRuntime, type: WorkerRequest["type"]): Promise<void> {
    if (this.session && MATERIALIZE_OPS.has(type)) {
      await this.materializeIntoRuntime(runtime);
    }
  }

  async ensurePageAvail(pageIndex: number): Promise<void> {
    if (!this.session) return;
    const ready = await this.session.ensurePageAvail(pageIndex);
    if (!ready) {
      throw new VellumError(
        "RENDER_FAILED",
        `Progressive PDF failed to fetch data for page ${pageIndex + 1}.`,
        { details: { pageIndex } },
      );
    }
  }

  async materializeIntoRuntime(runtime: PdfiumRuntime): Promise<void> {
    if (!this.session || runtime.hasFullDocBytes()) return;
    const prev = this.session;
    const fullBytes = await prev.materializeFullBytes();
    if (this.session !== prev) return;
    // Reload full bytes (which closes the old PDFium docHandle) BEFORE destroying avail callbacks (#876).
    runtime.reloadPdfBytesPreservingState(fullBytes);
    this.session = null;
    prev.destroy();
  }

  private async openProgressiveCommitted(
    runtime: PdfiumRuntime,
    request: Extract<WorkerRequest, { type: "openProgressive" }>,
    onOpened: () => void,
    epoch: number,
  ): Promise<WorkerResponse> {
    const pdfium = runtime.requirePdfiumModule();
    const params: ProgressiveOpenParams = {
      url: request.url,
      fileName: request.fileName,
      password: request.password,
      chunkSize: request.chunkSize,
      maxDocumentBytes: request.maxDocumentBytes,
      headers: request.headers,
      credentials: request.credentials,
    };
    const result = await ProgressivePdfSession.open(pdfium, params);
    // Reject late opens superseded by a newer open/openProgressive request (#877).
    if (epoch !== this.openEpoch) {
      if (result.ok) {
        pdfium._FPDF_CloseDocument(result.docHandle);
        result.session.destroy();
      }
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Progressive document load was superseded.");
    }
    const prevSession = this.session;
    if (result.ok) {
      const document = runtime.openExternalDocHandle(
        result.docHandle,
        request.fileName,
        request.password,
      );
      this.session = result.session;
      prevSession?.destroy();
      onOpened();
      return {
        id: request.id,
        ok: true,
        type: "openProgressive",
        document,
        stats: result.session.getStats(),
      };
    }
    const bytes =
      result.fallbackBytes ??
      new Uint8Array(
        await (
          await fetch(request.url, { headers: request.headers, credentials: request.credentials })
        ).arrayBuffer(),
      );
    if (epoch !== this.openEpoch) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "Progressive document load was superseded.");
    }
    // Open fallback bytes (closing old PDFium doc) BEFORE destroying prior avail callbacks (#876).
    const document = runtime.open(bytes, request.fileName, request.password);
    this.session = null;
    prevSession?.destroy();
    onOpened();
    return {
      id: request.id,
      ok: true,
      type: "openProgressive",
      document,
      stats: {
        active: false,
        linearized: false,
        totalBytes: bytes.byteLength,
        loadedBytes: bytes.byteLength,
        requestCount: 1,
        rangeSupported: false,
        fallbackToFullGet: true,
        firstPageReady: true,
      },
    };
  }

  async handleRequest(
    runtime: PdfiumRuntime,
    request: WorkerRequest,
    onOpened: () => void,
  ): Promise<WorkerResponse | null> {
    if (request.type === "getProgressiveStats") {
      return { id: request.id, ok: true, type: "getProgressiveStats", stats: this.getStats() };
    }
    if (request.type !== "openProgressive") return null;
    const epoch = this.bumpOpenEpoch();
    return this.openProgressiveCommitted(runtime, request, onOpened, epoch);
  }

  close(): void {
    this.bumpOpenEpoch();
    if (this.session) {
      this.session.destroy();
      this.session = null;
    }
  }
}

export { createPdfiumAvailSession };
