import {
  countPendingRedactions,
  formatErrorMessage,
  isSandboxFrameMessage,
  isSandboxHostMessage,
  isTrustedSandboxOrigin,
  resolveEffectiveUiPermissions,
  SANDBOX_PROTOCOL_VERSION,
  type SandboxFrameToHostMessage,
  type SandboxHostToFrameMessage,
  sanitizeDisplayName,
  type VellumEngine,
  VellumError,
} from "@vellum-sdk/core";
import { printDocumentHighDpi } from "./controllers/print-controller.js";
import type { VellumViewerElement } from "./vellum-viewer.js";

const envelope = { version: SANDBOX_PROTOCOL_VERSION, channel: "vellum-sandbox" } as const;
const installed = new WeakSet<Window>();
type LoadRequest = Extract<SandboxHostToFrameMessage, { type: "load-document" }>;
type ExportRequest = Exclude<SandboxHostToFrameMessage, LoadRequest>;

interface ActiveDocument {
  engine: VellumEngine;
  generation: number;
  epoch: number;
}

function failure(
  viewer: VellumViewerElement,
  code: "SANDBOX_CONFIGURATION" | "SANDBOX_REQUEST_FAILED" = "SANDBOX_REQUEST_FAILED",
) {
  return new VellumError(code, formatErrorMessage(code, viewer.locale));
}

/**
 * Install the v1 receiver inside a dedicated viewer frame. Configure the parent
 * origin in the embedding application, independently of incoming messages.
 * Dispose it before reusing the frame for another host.
 */
export function installSandboxFrame(viewer: VellumViewerElement, hostOrigin: string): () => void {
  const frame = viewer.ownerDocument.defaultView;
  if (
    !frame ||
    frame.parent === frame ||
    !isTrustedSandboxOrigin(frame.origin, frame.origin) ||
    !isTrustedSandboxOrigin(hostOrigin, hostOrigin) ||
    new URL(hostOrigin).origin !== hostOrigin ||
    frame.origin === hostOrigin ||
    installed.has(frame)
  ) {
    throw failure(viewer, "SANDBOX_CONFIGURATION");
  }
  const host = frame.parent;
  const lifetime = new AbortController();
  const queue: SandboxHostToFrameMessage[] = [];
  let running = false;
  let active: ActiveDocument | undefined;

  const dispose = () => {
    if (lifetime.signal.aborted) return;
    frame.removeEventListener("message", receive);
    installed.delete(frame);
    queue.length = 0;
    active = undefined;
    lifetime.abort();
  };

  function send(message: SandboxFrameToHostMessage): void {
    if (lifetime.signal.aborted) return;
    if (!isSandboxFrameMessage(message)) throw failure(viewer);
    const transfer = message.type === "document-saved" ? [message.bytes] : [];
    host.postMessage(message, hostOrigin, transfer);
  }

  function requireViewer() {
    if (
      lifetime.signal.aborted ||
      !viewer.isConnected ||
      viewer.inert ||
      viewer.ownerDocument.defaultView !== frame
    )
      throw failure(viewer);
  }

  function currentDocument({ engine, generation, epoch }: ActiveDocument) {
    requireViewer();
    const state = engine.getState();
    if (
      viewer.getLoadEpoch() !== epoch ||
      viewer.getEngine() !== engine ||
      engine.getDocumentGeneration() !== generation ||
      !state.loaded ||
      state.loading ||
      !state.document
    ) {
      throw failure(viewer);
    }
    return state.document;
  }

  async function load(request: LoadRequest) {
    // A failed viewer load can leave an older document on screen. It no longer
    // belongs to the host's current request, even if loadDocument resolves.
    active = undefined;
    requireViewer();
    const file = new File([request.bytes], request.fileName, { type: request.mimeType });
    const { signal } = lifetime;
    let failed = false;
    const onError = (event: Event) => {
      if (event.target === viewer) failed = true;
    };
    viewer.addEventListener("viewer-error", onError, { signal });
    try {
      const opening = viewer.loadDocument(file, { password: request.password, signal });
      const epoch = viewer.getLoadEpoch();
      await opening;
      if (signal.aborted || failed || viewer.getLastLoadedSource() !== file) throw failure(viewer);
      const engine = viewer.getEngine();
      const generation = engine.getDocumentGeneration();
      if (generation === undefined) throw failure(viewer);
      const candidate = { engine, generation, epoch };
      const doc = currentDocument(candidate);
      send({
        ...envelope,
        type: "document-loaded",
        requestId: request.requestId,
        pageCount: doc.pageCount,
        // Only echo the host-supplied name, never embedded document metadata.
        title: sanitizeDisplayName(request.fileName),
      });
      active = candidate;
    } finally {
      viewer.removeEventListener("viewer-error", onError);
    }
  }

  async function prepareExport(target: ActiveDocument) {
    const { engine } = target;
    currentDocument(target);
    const pending = engine.getPendingEdits();
    if (pending) await pending;
    const doc = currentDocument(target);
    const revision = engine.getEditRevision();
    const check = () => {
      if (
        currentDocument(target) !== doc ||
        engine.getPendingEdits() ||
        engine.getEditRevision() !== revision
      )
        throw failure(viewer);
    };
    check();
    const annotations = doc.mimeType === "application/pdf" ? await engine.listAnnotations() : [];
    check();
    // v1 has no interactive review step. Pending marks must be resolved in the viewer.
    if (countPendingRedactions(annotations)) throw failure(viewer);
    return { check, doc, includeAnnotations: annotations.length > 0 };
  }

  async function exportDocument(request: ExportRequest) {
    // Old v1 hosts can still send the removed option. Reject true with a
    // correlated error instead of returning untouched bytes or timing out.
    if (
      request.type === "save-document" &&
      "scrubMetadata" in request &&
      request.scrubMetadata === true
    )
      throw failure(viewer);
    const target = active;
    if (!target) throw failure(viewer);
    const { engine } = target;
    const genericPrintTitle = viewer.genericPrintTitle;
    const { check, doc, includeAnnotations } = await prepareExport(target);
    check();
    if (request.type === "print-request") {
      if (!resolveEffectiveUiPermissions(doc, viewer.respectPermissions).canPrint)
        throw failure(viewer);
      const printed = await printDocumentHighDpi(engine, {
        genericPrintTitle: genericPrintTitle || viewer.genericPrintTitle,
        locale: viewer.locale,
      });
      if (!printed) throw failure(viewer);
      return; // v1 has no print acknowledgement.
    }
    const saved = includeAnnotations
      ? await viewer.saveDocument({ includeAnnotations: true })
      : await viewer.saveDocument();
    check();
    // Do not detach the engine's buffer or expose bytes outside a returned subarray.
    const bytes = new Uint8Array(saved).buffer;
    send({ ...envelope, type: "document-saved", requestId: request.requestId, bytes });
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (queue.length && !lifetime.signal.aborted) {
        const request = queue.shift();
        if (!request) break;
        try {
          if (request.type === "load-document") await load(request);
          else await exportDocument(request);
        } catch {
          send({
            ...envelope,
            type: "error",
            requestId: request.requestId,
            message: formatErrorMessage("SANDBOX_REQUEST_FAILED", viewer.locale),
          });
        }
      }
    } finally {
      running = false;
    }
  }

  function receive(event: MessageEvent<unknown>) {
    if (
      event.source !== host ||
      event.origin !== hostOrigin ||
      !isTrustedSandboxOrigin(event.origin, hostOrigin) ||
      !isSandboxHostMessage(event.data)
    )
      return;
    queue.push(event.data);
    void drain().catch(dispose);
  }

  installed.add(frame);
  frame.addEventListener("message", receive);
  try {
    send({ ...envelope, type: "ready" });
  } catch {
    dispose();
    throw failure(viewer, "SANDBOX_CONFIGURATION");
  }
  return dispose;
}
