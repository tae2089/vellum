import type { PdfLayer, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { viewerAnnotationPermissions } from "../src/controllers/annotation-access.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { dispatchViewerShortcut } from "../src/controllers/keyboard-controller.js";
import { createViewerShellActions } from "../src/controllers/viewer-actions.js";
import { createViewerAnnotHandlers } from "../src/controllers/viewer-annot-lifecycle.js";
import { applyViewerRedactions } from "../src/controllers/viewer-lifecycle.js";
import {
  shellAccess,
  updateViewerAccess,
  viewerAccess,
  viewerPermissions,
} from "../src/controllers/viewer-permissions.js";
import { createViewerKeyArgs } from "../src/controllers/viewer-shell-props.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

function setup() {
  const state = {
    generation: 1,
    loaded: true,
    loading: false,
    document: { mimeType: "application/pdf", permissions: { modify: false, annotate: false } },
  };
  const engine = {
    getState: () => state,
    getDocumentGeneration: () => state.generation,
    supportsRedaction: () => true,
    addAnnotation: vi.fn(),
    listAnnotations: vi.fn(),
    setLayerVisibility: vi.fn(async () => {}),
  } as unknown as VellumEngine;
  const host = {
    viewerState: state,
    getEngine: () => engine,
    style: { setProperty: vi.fn() },
    readOnly: false,
    respectPermissions: false,
    disableForms: false,
  } as unknown as VellumViewerElement;
  const annotations = new AnnotationController(
    viewerAnnotationPermissions(host),
    () => viewerPermissions(host).canModify,
  );
  const access = () =>
    shellAccess({ ...viewerAccess(host), viewerState: host.viewerState, annotations });
  return { host, state, annotations, access, engine };
}

function layerSetup() {
  const { host, state, engine, annotations } = setup();
  const initial = [
    { id: "a", name: "A", visible: true, objNum: 1 },
    { id: "b", name: "B", visible: false, objNum: 2 },
  ];
  const panel = { pdfLayers: initial };
  const emitError = vi.fn();
  const triggerRerender = vi.fn();
  const actions = createViewerShellActions({
    host,
    getEngine: host.getEngine,
    annotations,
    getPdfLayers: () => panel.pdfLayers,
    renderer: { clearPageCache: vi.fn() },
    requestUpdate: vi.fn(),
    patch: ({ pdfLayers }: { pdfLayers: PdfLayer[] }) => {
      panel.pdfLayers = pdfLayers;
    },
    emitError,
    triggerRerender,
  } as never);
  function delayNextChange() {
    let reject!: (error: Error) => void;
    let resolve!: () => void;
    const wait = new Promise<void>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    vi.mocked(engine.setLayerVisibility).mockReturnValueOnce(wait);
    return { resolve, reject };
  }
  return {
    host,
    engine,
    state,
    actions,
    initial,
    panel,
    emitError,
    triggerRerender,
    delayNextChange,
  };
}

describe("edits during document replacement (#1714)", () => {
  it("ignores late layer failures and refreshes from a replaced document", async () => {
    const { state, actions, panel, emitError, triggerRerender, delayNextChange } = layerSetup();
    const first = delayNextChange();
    actions.onLayerHideAll();
    const last = delayNextChange();
    actions.onLayerShowAll();
    state.generation++;
    state.document = { ...state.document };
    first.resolve();
    last.reject(new Error("old layers"));
    await Promise.resolve();
    expect(triggerRerender).not.toHaveBeenCalled();
    expect(emitError).not.toHaveBeenCalled();
    expect(panel.pdfLayers.map((layer) => layer.visible)).toEqual([true, true]);
  });

  it("restores layers after a page edit changes metadata on the same document", async () => {
    const { state, actions, initial, panel, emitError, delayNextChange } = layerSetup();
    const layer = delayNextChange();
    actions.onLayerHideAll();
    state.document = { ...state.document };
    const error = new Error("failed on original document");
    layer.reject(error);
    await Promise.resolve();
    expect(emitError).toHaveBeenCalledExactlyOnceWith(error);
    expect(panel.pdfLayers).toBe(initial);
  });

  it("blocks layer edits in a read-only viewer", () => {
    const { host, engine, actions, initial, panel } = layerSetup();
    host.readOnly = true;
    actions.onLayerToggle("a", false);
    actions.onLayerHideAll();
    actions.onLayerShowAll();
    expect(panel.pdfLayers).toBe(initial);
    expect(engine.setLayerVisibility).not.toHaveBeenCalled();
  });

  it("keeps the latest layer change when an earlier request fails", async () => {
    const { actions, panel, emitError, triggerRerender, delayNextChange } = layerSetup();
    const first = delayNextChange();
    actions.onLayerHideAll();
    actions.onLayerToggle("b", true);
    await Promise.resolve();
    first.reject(new Error("superseded request"));
    await Promise.resolve();
    expect(panel.pdfLayers.map((layer) => layer.visible)).toEqual([false, true]);
    expect(triggerRerender).toHaveBeenCalledOnce();
    expect(emitError).not.toHaveBeenCalled();
  });

  it("restores the last valid layers if both pending changes fail", async () => {
    const { actions, panel, initial, emitError, delayNextChange } = layerSetup();
    const first = delayNextChange();
    actions.onLayerHideAll();
    const last = delayNextChange();
    actions.onLayerShowAll();
    first.reject(new Error("superseded request"));
    await Promise.resolve();
    expect(panel.pdfLayers.map((layer) => layer.visible)).toEqual([true, true]);
    const error = new Error("latest request");
    last.reject(error);
    await Promise.resolve();
    expect(panel.pdfLayers).toBe(initial);
    expect(emitError).toHaveBeenCalledExactlyOnceWith(error);
  });

  it("checks late page, form, layer and redaction commands before the next Lit update", async () => {
    const { host, state, annotations, engine } = setup();
    const updateFormField = vi.fn();
    const runPageMutation = vi.fn();
    const mergeDocument = vi.fn();
    const actions = createViewerShellActions({
      host,
      getEngine: host.getEngine,
      annotations,
      renderer: { updateFormField, clearPageCache: vi.fn() },
      runPageMutation,
      mergeDocument,
      requestUpdate: vi.fn(),
      patch: vi.fn(),
      triggerRerender: vi.fn(),
    } as never);
    const edit = async () => {
      actions.onFormFieldChange(0, 1, "changed");
      actions.onLayerHideAll();
      await actions.runPageMutation(vi.fn());
      await actions.mergeDocument("other.pdf");
    };
    state.loading = true;
    await edit();
    const mutations = [updateFormField, runPageMutation, mergeDocument, engine.setLayerVisibility];
    for (const mutation of mutations) expect(mutation).not.toHaveBeenCalled();
    const result = applyViewerRedactions(annotations, engine, vi.fn(), vi.fn(), vi.fn());
    state.loading = false;
    await expect(result).resolves.toMatchObject({ appliedRegions: 0 });
    expect(engine.listAnnotations).not.toHaveBeenCalled();
    await edit();
    for (const mutation of mutations) expect(mutation).toHaveBeenCalledTimes(1);
  });

  it("cancels a gesture and ignores active-tool input until the original document returns", () => {
    const { host, state, annotations, access } = setup();
    const emitMutation = vi.fn();
    const handlers = createViewerAnnotHandlers({
      annotations,
      getEngine: host.getEngine,
      getViewerState: () => host.viewerState,
      getLocale: () => "ko",
      emitMutation,
      requestUpdate: vi.fn(),
    });
    annotations.setTool("ink");
    handlers.handleAnnotStart(0, { x: 0.2, y: 0.2 });
    expect(annotations.draft).not.toBeNull();
    state.loading = true;
    updateViewerAccess(host, annotations);
    expect(access()).toMatchObject({
      readOnly: false,
      annotationsSupported: false,
      redactDisabled: true,
    });
    expect(viewerAccess(host).disableForms).toBe(true);
    handlers.handleAnnotStart(0, { x: 0.5, y: 0.5 });
    expect(annotations.draft).toBeNull();
    state.loading = false;
    updateViewerAccess(host, annotations);
    handlers.handleAnnotEnd();
    expect(emitMutation).not.toHaveBeenCalled();
    expect(access()).toMatchObject({ annotationsSupported: true, redactDisabled: false });
    expect(viewerAccess(host).disableForms).toBe(false);
    handlers.handleAnnotStart(0, { x: 0.7, y: 0.3 });
    expect(annotations.draft?.tool).toBe("ink");
  });

  it("disables annotation shortcuts without discarding history, selection or access policies", () => {
    const { host, state, annotations } = setup();
    annotations.history = { canUndo: true, canRedo: true };
    annotations.setTool("note");
    const note = annotations.startDraft(0, { x: 0, y: 0 }, 0, "Note");
    if (!note) throw new Error("Expected a note");
    annotations.annotations = [note];
    annotations.selectAnnotation(note.id);
    const shortcuts = {
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onDeleteSelected: vi.fn(),
      onOpenSearch: vi.fn(),
      onCloseSearch: vi.fn(),
      onCloseSignatureModal: vi.fn(),
      onResetSelection: vi.fn(),
    };
    const dispatch = () => {
      const args = createViewerKeyArgs(true, annotations, false, false, shortcuts);
      dispatchViewerShortcut({ key: "z", ctrlKey: true }, args);
      dispatchViewerShortcut({ key: "y", ctrlKey: true }, args);
      dispatchViewerShortcut({ key: "Delete" }, args);
    };
    state.loading = true;
    dispatch();
    state.loading = false;
    host.respectPermissions = true;
    dispatch();
    host.respectPermissions = false;
    host.readOnly = true;
    dispatch();
    const edits = [shortcuts.onUndo, shortcuts.onRedo, shortcuts.onDeleteSelected];
    for (const edit of edits) expect(edit).not.toHaveBeenCalled();
    host.readOnly = false;
    dispatch();
    for (const edit of edits) expect(edit).toHaveBeenCalledTimes(1);
  });
});
