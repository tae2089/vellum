import {
  getMessages,
  type VellumEngine,
  VellumError,
  type VellumLocale,
  type ViewerState,
} from "@vellum/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import {
  createViewerShellActions,
  type EncryptNotice,
  type ViewerActionContext,
} from "../src/controllers/viewer-actions.js";
import { buildViewerSnapshotFromElement } from "../src/controllers/viewer-host-actions.js";

function documentActions(locale: VellumLocale) {
  const host = Object.assign(new EventTarget(), {
    locale: "en" as VellumLocale,
    encryptNotice: null as EncryptNotice,
  });
  const patch = vi.fn<ViewerActionContext["patch"]>((next) => {
    Object.assign(host, next);
  });
  const notices = () => {
    const { encryptError, encryptStatus } = buildViewerSnapshotFromElement(
      host,
      {} as Parameters<typeof buildViewerSnapshotFromElement>[1],
    );
    return { encryptError, encryptStatus };
  };
  const emitError = vi.fn<ViewerActionContext["emitError"]>();
  const saveDocument = vi
    .fn<ViewerActionContext["saveDocument"]>()
    .mockResolvedValue(new Uint8Array([1]));
  const search = new SearchController();
  const applyRedactions = vi.fn<VellumEngine["applyRedactions"]>().mockResolvedValue({
    pagesModified: 0,
    removedObjects: 0,
    appliedRegions: 0,
  });
  const engine: Pick<VellumEngine, "applyRedactions"> = { applyRedactions };
  const ctx: Partial<ViewerActionContext> = {
    host,
    patch,
    emitError,
    saveDocument,
    search,
    annotations: new AnnotationController(),
    getEngine: () => engine as VellumEngine,
    getViewerState: () => ({ document: null }) as ViewerState,
  };
  const actions = createViewerShellActions(ctx as ViewerActionContext);
  // A viewer can switch locale without rebuilding its action handlers.
  host.locale = locale;
  return { actions, host, patch, notices, emitError, saveDocument, search, applyRedactions };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(["ko", "en"] as const)("Document notices in %s (#1266)", (locale) => {
  const ui = getMessages(locale).ui;
  const otherLocale = locale === "ko" ? "en" : "ko";
  const otherUi = getMessages(otherLocale).ui;

  it("rejects empty encryption credentials before saving", () => {
    const { actions, host, notices, emitError, saveDocument } = documentActions(locale);
    actions.onEncryptSave({ userPassword: "" });
    expect(saveDocument).not.toHaveBeenCalled();
    expect(notices()).toEqual({ encryptStatus: "", encryptError: ui.encryptPasswordRequired });
    host.locale = otherLocale;
    expect(notices()).toEqual({ encryptStatus: "", encryptError: otherUi.encryptPasswordRequired });
    expect(emitError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "INVALID_PASSWORD", message: ui.encryptPasswordRequired }),
    );
  });

  it("uses the current locale when the encrypted PDF finishes saving", async () => {
    const click = vi.fn();
    vi.stubGlobal("document", { createElement: () => ({ click }) });
    const { actions, host, notices, emitError } = documentActions(otherLocale);
    actions.onEncryptSave({ userPassword: "", ownerPassword: "test-owner" });
    host.locale = locale;
    await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(notices()).toEqual({ encryptStatus: ui.encryptSaveSuccess, encryptError: "" });
    host.locale = otherLocale;
    expect(notices()).toEqual({ encryptStatus: otherUi.encryptSaveSuccess, encryptError: "" });
    expect(emitError).not.toHaveBeenCalled();
  });

  it("shows a localized save failure and forwards the original error only to the host", async () => {
    const { actions, host, notices, emitError, saveDocument } = documentActions(locale);
    const error = new VellumError("PAGE_OPERATION_FAILED", "synthetic diagnostic");
    saveDocument.mockRejectedValueOnce(error);
    actions.onEncryptSave({ userPassword: "test-user" });
    await vi.waitFor(() => expect(emitError).toHaveBeenCalledTimes(1));
    expect(emitError.mock.calls[0]?.[0]).toBe(error);
    expect(notices()).toEqual({ encryptStatus: "", encryptError: ui.encryptSaveFailed });
    host.locale = otherLocale;
    expect(notices()).toEqual({ encryptStatus: "", encryptError: otherUi.encryptSaveFailed });
  });

  it("retains matches and reports a localized error if nothing was redacted", async () => {
    const { actions, search, emitError, applyRedactions, patch } = documentActions(locale);
    search.setResult({
      query: "x",
      matches: [{ pageIndex: 0, rects: [{ left: 0.1, top: 0.2, width: 0.1, height: 0.03 }] }],
    });
    actions.redactMatches();
    await vi.waitFor(() => expect(patch).toHaveBeenLastCalledWith({ redacting: false }));
    expect(applyRedactions).toHaveBeenCalledTimes(1);
    expect(emitError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "ANNOTATION_FAILED", message: ui.noMatchesRedacted }),
    );
    expect(search.total).toBe(1);
  });
});
