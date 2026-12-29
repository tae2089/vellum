import { VellumError } from "../errors.js";
import { extractFileName } from "../source-file-name.js";
import { rereadRuntimeMarks } from "./pdfium-annot-reread.js";
import { createPdfiumAvailSession } from "./pdfium-avail.js";
import {
  type ProgressiveOpenParams,
  ProgressivePdfSession,
  type ProgressivePdfStats,
} from "./pdfium-progressive.js";
import type { PdfiumRuntime } from "./pdfium-runtime.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";

// Classification is exhaustive so new PDF edits must choose when the full file is needed.
// The annotation store is independent of PDFium and survives a full reload.
const requirements = {
  init: "lifecycle",
  open: "lifecycle",
  openProgressive: "lifecycle",
  getProgressiveStats: "lifecycle",
  close: "lifecycle",
  render: "page",
  renderTile: "page",
  getPageText: "page",
  addAnnotation: "store",
  removeAnnotation: "store",
  updateAnnotation: "store",
  clearAnnotations: "store",
  listAnnotations: "store",
  undo: "store",
  redo: "store",
  getHistoryState: "store",
  exportXfdf: "store",
  importXfdf: "store",
  exportAnnotationsJson: "store",
  search: "full",
  clearSearchIndex: "store",
  extractPages: "full",
  getPageLinks: "page",
  getTextObjects: "full",
  replaceTextObject: "full",
  setLayerVisibility: "full",
  deletePage: "full",
  rotatePage: "full",
  movePage: "full",
  mergeDocument: "full",
  saveDocument: "full",
  applyRedactions: "full",
  setRedactionSecurityState: "store",
  verifySignatures: "full",
  validateCompliance: "full",
  optimizeDocument: "full",
  convertToPdfA2b: "full",
  getFormFields: "page",
  setFormFieldValue: "full",
  createFormField: "full",
} satisfies Record<WorkerRequest["type"], "lifecycle" | "page" | "store" | "full">;

function changedDocument() {
  return new VellumError("DOCUMENT_NOT_LOADED", "The requested PDF was closed or replaced.");
}

export class WorkerProgressiveController {
  private session: ProgressivePdfSession | null = null;
  private maxInMemoryBytes = 100 * 1024 * 1024;
  private openEpoch = 0;
  private documentEpoch = 0;
  private materializing?: Promise<void>;
  private readonly waiters = new Set<() => void>();

  /** Failed opens keep the current document. Only a committed replacement invalidates requests. */
  guardRequest(type?: WorkerRequest["type"]) {
    const epoch = this.documentEpoch;
    return () => {
      if (epoch !== this.documentEpoch && (!type || requirements[type] !== "lifecycle"))
        throw changedDocument();
    };
  }

  // A page read may still be waiting for the network. Wake it immediately when
  // full bytes replace the session, or reject it if the document itself changed.
  private async duringSession<T>(read: Promise<T>) {
    const session = this.session;
    let notify!: () => void;
    const transitioned = new Promise<undefined>((resolve) => {
      notify = () => resolve(undefined);
    });
    this.waiters.add(notify);
    try {
      return await Promise.race([read, transitioned]);
    } catch (error) {
      if (this.session === session) throw error;
    } finally {
      this.waiters.delete(notify);
    }
  }

  private commit(next: ProgressivePdfSession | null, sameDocument = false) {
    const previous = this.session;
    if (!sameDocument) this.documentEpoch++;
    this.session = next;
    this.materializing = undefined;
    for (const notify of this.waiters) notify();
    this.waiters.clear();
    previous?.destroy();
  }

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
    if (this.session && requirements[type] === "full") {
      await this.materializeIntoRuntime(runtime);
    }
  }

  async ensurePageAvail(pageIndex: number, runtime: PdfiumRuntime): Promise<void> {
    const session = this.session;
    if (!session) return;
    const current = this.guardRequest();
    const ready = await this.duringSession(session.pageAvailability(pageIndex));
    current();
    if (session !== this.session) return;
    if (ready === "reload") return this.materializeIntoRuntime(runtime);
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
    const totalBytes = this.session.getStats().totalBytes;
    if (totalBytes > this.maxInMemoryBytes) {
      throw new VellumError(
        "STREAMING_MEMORY_LIMIT_EXCEEDED",
        "Streaming PDF exceeds the in-memory budget for full-document operations.",
        { details: { sizeBytes: totalBytes, maxDocumentBytes: this.maxInMemoryBytes } },
      );
    }
    const current = this.guardRequest();
    this.materializing ??= this.loadFullDocument(runtime, this.session);
    const task = this.materializing;
    try {
      await task;
      current();
    } finally {
      if (this.materializing === task) this.materializing = undefined;
    }
  }

  private async loadFullDocument(runtime: PdfiumRuntime, session: ProgressivePdfSession) {
    const expected = session.getStats().totalBytes;
    let bytes: Uint8Array | undefined;
    try {
      bytes = await this.duringSession(session.materializeFullBytes());
    } catch (error) {
      if (error instanceof VellumError) throw error;
      throw new VellumError("FETCH_FAILED", "Could not load the complete PDF.", { cause: error });
    }
    if (session !== this.session) throw changedDocument();
    if (!bytes?.byteLength || bytes.byteLength !== expected)
      throw new VellumError("FETCH_FAILED", "Incomplete PDF download.");
    // Close the old PDFium document before disposing its availability callbacks (#876).
    runtime.reloadPdfBytesPreservingState(bytes);
    rereadRuntimeMarks(runtime, bytes);
    this.commit(null, true);
  }

  private async openProgressiveCommitted(
    runtime: PdfiumRuntime,
    request: Extract<WorkerRequest, { type: "openProgressive" }>,
    onOpened: () => void,
    epoch: number,
  ): Promise<WorkerResponse> {
    const pdfium = runtime.requirePdfiumModule();
    const maxInMemoryBytes = request.maxInMemoryBytes ?? 100 * 1024 * 1024;
    const params: ProgressiveOpenParams = {
      url: request.url,
      blob: request.blob,
      fileName: request.fileName,
      password: request.password,
      chunkSize: request.chunkSize,
      maxDocumentBytes: request.maxDocumentBytes,
      maxInMemoryBytes,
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
    const fileName = request.fileName ?? extractFileName(request.url, result.contentDisposition);
    if (result.ok) {
      let document: ReturnType<PdfiumRuntime["openExternalDocHandle"]>;
      try {
        document = runtime.openExternalDocHandle(result.docHandle, fileName, request.password);
      } catch (error) {
        // Runtime releases the rejected handle before its availability callbacks go away.
        result.session.destroy();
        throw error;
      }
      this.maxInMemoryBytes = maxInMemoryBytes;
      this.commit(result.session);
      onOpened();
      return {
        id: request.id,
        ok: true,
        type: "openProgressive",
        document,
        stats: result.session.getStats(),
      };
    }
    // Only open bytes obtained through the bounded progressive reader.
    const bytes = result.fallbackBytes;
    // Open fallback bytes (closing old PDFium doc) BEFORE destroying prior avail callbacks (#876).
    const document = runtime.open(bytes, fileName, request.password);
    this.commit(null);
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
    this.commit(null);
  }
}

export { createPdfiumAvailSession };
