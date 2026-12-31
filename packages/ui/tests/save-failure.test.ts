import { type VellumEngine, VellumError, type ViewerState } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { clearSaveFailure, getSaveFailure, trackSave } from "../src/controllers/save-failure.js";
import {
  createViewerShellActions,
  type ViewerActionContext,
} from "../src/controllers/viewer-actions.js";

function saver() {
  let epoch = 1;
  const host = Object.assign(new EventTarget(), {
    getLoadEpoch: () => epoch,
    requestUpdate: vi.fn(),
  });
  const saveDocument = vi
    .fn<ViewerActionContext["saveDocument"]>()
    .mockResolvedValue(new Uint8Array([1]));
  const emitError = vi.fn<ViewerActionContext["emitError"]>();
  const ctx: Partial<ViewerActionContext> = {
    host,
    saveDocument,
    emitError,
    patch: () => {},
    annotations: new AnnotationController(),
    getEngine: () => ({}) as VellumEngine,
    getViewerState: () => ({ document: null }) as ViewerState,
  };
  return {
    actions: createViewerShellActions(ctx as ViewerActionContext),
    host,
    saveDocument,
    emitError,
    openAnother: () => epoch++,
    failure: () => getSaveFailure(host),
  };
}

const failed = () => new VellumError("PAGE_OPERATION_FAILED", "cannot write");

describe("save failure notice (#4625)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("remembers which kind of save failed and still reports the error", async () => {
    const { actions, saveDocument, emitError, failure } = saver();
    saveDocument.mockRejectedValue(failed());
    expect(failure()).toBeUndefined();
    actions.savePdf();
    await vi.waitFor(() => expect(failure()).toBe("save"));
    actions.flattenPdf();
    await vi.waitFor(() => expect(failure()).toBe("flatten"));
    expect(emitError).toHaveBeenCalledTimes(2);
  });

  it("clears when a new attempt starts and stays clear once it succeeds", async () => {
    vi.stubGlobal("document", { createElement: () => ({ click: () => {} }) });
    const { actions, saveDocument, failure, host } = saver();
    saveDocument.mockRejectedValueOnce(failed());
    actions.savePdf();
    await vi.waitFor(() => expect(failure()).toBe("save"));
    const saved = new Promise((done) => host.addEventListener("vellum-pdf-save", done));
    actions.savePdf();
    expect(failure()).toBeUndefined();
    await saved;
    expect(failure()).toBeUndefined();
  });

  it("can be dismissed", async () => {
    const { actions, saveDocument, failure, host } = saver();
    saveDocument.mockRejectedValue(failed());
    actions.savePdf();
    await vi.waitFor(() => expect(failure()).toBe("save"));
    clearSaveFailure(host);
    expect(failure()).toBeUndefined();
  });

  it("never follows the reader to another document", async () => {
    const { actions, saveDocument, emitError, openAnother, failure } = saver();
    saveDocument.mockRejectedValue(failed());
    actions.savePdf();
    await vi.waitFor(() => expect(failure()).toBe("save"));
    openAnother();
    expect(failure()).toBeUndefined();

    actions.savePdf();
    openAnother();
    await vi.waitFor(() => expect(emitError).toHaveBeenCalledTimes(2));
    expect(failure()).toBeUndefined();
  });

  it("stays quiet when the user keeps the signature instead of saving", async () => {
    vi.stubGlobal("window", { confirm: () => false });
    const { actions, saveDocument, emitError, failure } = saver();
    saveDocument.mockRejectedValue(
      new VellumError("PAGE_OPERATION_FAILED", "signed", {
        details: { requiresAllowBreakingSignatures: "true" },
      }),
    );
    actions.savePdf();
    await vi.waitFor(() => expect(emitError).toHaveBeenCalledTimes(1));
    expect(failure()).toBeUndefined();
  });
});

it("a failure before the file is produced is remembered, but an interrupted document is not", () => {
  const host = { getLoadEpoch: () => 1 };
  const failed = trackSave(host, "flatten");
  failed(new VellumError("PDF_WORKER_ABORTED", "PDF WASM stopped."));
  expect(getSaveFailure(host)).toBeUndefined();
  failed(new Error("annotations unavailable"));
  expect(getSaveFailure(host)).toBe("flatten");
});
