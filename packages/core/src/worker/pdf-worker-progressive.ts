import { createPdfiumAvailSession } from "./pdfium-avail.js";
import {
  type ProgressiveOpenParams,
  ProgressivePdfSession,
  type ProgressivePdfStats,
} from "./pdfium-progressive.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

const MATERIALIZE_OPS = new Set<WorkerRequest["type"]>([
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

  getStats(): ProgressivePdfStats | null {
    return this.session ? this.session.getStats() : null;
  }

  hasActiveSession(): boolean {
    return this.session !== null;
  }

  async maybeMaterialize(runtime: PdfiumRuntime, type: WorkerRequest["type"]): Promise<void> {
    if (this.session && MATERIALIZE_OPS.has(type)) {
      await this.materializeIntoRuntime(runtime);
    }
  }

  async ensurePageAvail(pageIndex: number): Promise<void> {
    if (!this.session) return;
    await this.session.ensurePageAvail(pageIndex);
  }

  async materializeIntoRuntime(runtime: PdfiumRuntime): Promise<void> {
    if (!this.session || runtime.hasFullDocBytes()) return;
    const fullBytes = await this.session.materializeFullBytes();
    const prev = this.session;
    this.session = null;
    try {
      runtime.reloadPdfBytesPreservingState(fullBytes);
    } finally {
      prev.destroy();
    }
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

    this.close();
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
    onOpened();
    if (result.ok) {
      this.session = result.session;
      const document = runtime.openExternalDocHandle(
        result.docHandle,
        request.fileName,
        request.password,
      );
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
    const document = runtime.open(bytes, request.fileName, request.password);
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

  close(): void {
    if (this.session) {
      this.session.destroy();
      this.session = null;
    }
  }
}

export { createPdfiumAvailSession };
