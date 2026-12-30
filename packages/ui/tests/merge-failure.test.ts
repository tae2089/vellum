import {
  type DocumentAdapter,
  type DocumentInfo,
  enMessages,
  koMessages,
  VellumError,
} from "@vellum-sdk/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { formatLoadErrorTitle } from "../src/controllers/load-failure.js";
import { VellumViewerElement } from "../src/vellum-viewer.js";

function documentInfo(pageCount: number): DocumentInfo {
  return {
    title: "sample.pdf",
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, pageIndex) => ({
      pageIndex,
      width: 600,
      height: 800,
      rotation: 0,
    })),
    outline: [],
  };
}

async function openViewer() {
  const viewer = new VellumViewerElement();
  viewer.initEngine();
  const engine = viewer.getEngine();
  onTestFinished(() => engine.dispose());

  // Keep the real viewer, engine subscription and mutation handling active.
  const original = documentInfo(1);
  const load = vi.fn(async () => original);
  const mergeDocument = vi.fn<NonNullable<DocumentAdapter["mergeDocument"]>>();
  const listAnnotations = vi.fn(async () => []);
  engine.registerAdapter({
    id: "merge-test",
    canHandle: () => true,
    load,
    renderPage: async () => {},
    mergeDocument,
    listAnnotations,
    dispose: () => {},
  });
  await engine.load(new Uint8Array([1]));
  const onError = vi.fn<(event: Event) => void>();
  viewer.addEventListener("viewer-error", onError);
  return { viewer, load, original, mergeDocument, listAnnotations, onError };
}

describe("viewer.mergeDocument (#1262)", () => {
  it.each([
    {
      code: "PAGE_OPERATION_FAILED",
      error: new VellumError("PAGE_OPERATION_FAILED", "Merge failed"),
    },
    { code: "UNKNOWN", error: new Error("Adapter failed") },
  ])("rejects with the original error and emits one $code event", async ({ code, error }) => {
    const { viewer, original, mergeDocument, listAnnotations, onError } = await openViewer();
    mergeDocument.mockRejectedValueOnce(error);

    await expect(viewer.mergeDocument(new Uint8Array([2]))).rejects.toBe(error);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toMatchObject({ detail: { code, message: error.message } });
    expect(viewer.viewerState.document).toBe(original);
    expect(viewer.getEngine().isDocumentDirty()).toBe(false);
    expect(listAnnotations).not.toHaveBeenCalled();
  });

  it("resolves after updating the document and starting one annotation refresh", async () => {
    const { viewer, mergeDocument, listAnnotations, onError } = await openViewer();
    const merged = documentInfo(2);
    mergeDocument.mockResolvedValueOnce(merged);

    await expect(viewer.mergeDocument(new Uint8Array([2]))).resolves.toBeUndefined();

    expect(viewer.viewerState.document).toBe(merged);
    expect(viewer.getEngine().isDocumentDirty()).toBe(true);
    expect(listAnnotations).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("tells the user which file could not be merged and why (#2606)", async () => {
    const { viewer, original, mergeDocument } = await openViewer();
    mergeDocument.mockRejectedValueOnce(new VellumError("DOCUMENT_OPEN_FAILED", "Bad PDF"));
    const file = new File([new Uint8Array([2])], "broken.pdf", { type: "application/pdf" });

    await expect(viewer.mergeDocument(file)).rejects.toThrow("Bad PDF");

    expect(viewer.loadFailure).toMatchObject({ name: "broken.pdf", code: "DOCUMENT_OPEN_FAILED" });
    expect(viewer.viewerState.document).toBe(original);
    expect(formatLoadErrorTitle("en", viewer.loadFailure)).toBe(enMessages.ui.mergeFileFailed);
    expect(formatLoadErrorTitle("ko", viewer.loadFailure)).toBe(koMessages.ui.mergeFileFailed);

    mergeDocument.mockResolvedValueOnce(documentInfo(2));
    await viewer.mergeDocument(new Uint8Array([3]));
    expect(viewer.loadFailure).toBeNull();
  });

  it("does not report a failed merge over a document opened in the meantime (#2606)", async () => {
    const { viewer, load, mergeDocument } = await openViewer();
    load.mockResolvedValueOnce(documentInfo(1));
    let fail = (_: Error) => {};
    const pending = new Promise<DocumentInfo>((_, reject) => {
      fail = reject;
    });
    pending.catch(() => {}); // Opening a document may already have settled the merge.
    mergeDocument.mockReturnValueOnce(pending);
    const merge = viewer.mergeDocument(new Uint8Array([2]));
    const settled = expect(merge).rejects.toThrow();
    await viewer.getEngine().load(new Uint8Array([4]));
    fail(new VellumError("DOCUMENT_OPEN_FAILED", "Bad PDF"));
    await settled;
    expect(viewer.loadFailure).toBeNull();
  });
});
