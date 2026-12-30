import type { Annotation, DocumentAdapter, DocumentInfo, VellumEngine } from "@vellum-sdk/core";
import { VellumEngine as Engine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { printDocumentHighDpi } from "../src/controllers/print-controller.js";
import { handleViewerSrcChange } from "../src/controllers/viewer-lifecycle.js";
import {
  captureTabSnapshot,
  restoreTabViewport,
} from "../src/controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";

function makeDoc(title: string, pageCount = 2): DocumentInfo {
  return {
    title,
    mimeType: "application/pdf",
    pageCount,
    pages: Array.from({ length: pageCount }, (_, i) => ({
      pageIndex: i,
      width: 600,
      height: 800,
      rotation: 0 as const,
    })),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeNote(id: string, author: string | null): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
    color: { r: 255, g: 220, b: 0, a: 255 },
    author,
    createdAt: "2026-12-25T00:00:00.000Z",
    kind: { type: "note", contents: id },
  };
}

describe("Batch 13 UI races: src switch, tabs, print, annotations & XFDF guard", () => {
  it("#506 skips clearDoc when src attr is cleared after loading a File/Uint8Array source", () => {
    const loadDoc = vi.fn();
    const clearDoc = vi.fn();
    handleViewerSrcChange("", "/sample.pdf", null, () => {}, loadDoc, clearDoc, true);
    expect(clearDoc).not.toHaveBeenCalled();

    handleViewerSrcChange("", "/sample.pdf", null, () => {}, loadDoc, clearDoc, false);
    expect(clearDoc).toHaveBeenCalledTimes(1);
  });

  it("#533 preserves clean PDF bytes, password, and viewport state in tab snapshots", async () => {
    const original = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
    const file = new File([original], "clean.pdf", { type: "application/pdf" });
    const saveDocument = vi.fn(async () => new Uint8Array([9, 9, 9]));
    const viewer = {
      getLastLoadedOptions: () => ({ password: "secret" }),
      getEngine: () => ({
        getState: () => ({
          loaded: true,
          document: makeDoc("clean.pdf", 4),
          currentPage: 3,
          zoom: 1.5,
          rotation: 90,
        }),
        isDocumentDirty: () => false,
        listAnnotations: async () => [],
      }),
      saveDocument,
    } as unknown as VellumViewerElement;

    const snap = await captureTabSnapshot(viewer, file, "clean");
    expect(saveDocument).not.toHaveBeenCalled();
    expect(snap.password).toBe("secret");
    expect(snap.currentPage).toBe(3);
    expect(snap.zoom).toBe(1.5);
    expect(snap.rotation).toBe(90);
    expect(snap.source).toBeInstanceOf(File);
    expect(new Uint8Array(await (snap.source as File).arrayBuffer())).toEqual(original);

    const setZoom = vi.fn();
    const rotateClockwise = vi.fn();
    const goToPage = vi.fn();
    restoreTabViewport(
      {
        getEngine: () => ({ setZoom, rotateClockwise }),
        goToPage,
      } as unknown as VellumViewerElement,
      snap,
    );
    expect(setZoom).toHaveBeenCalledWith(1.5);
    expect(rotateClockwise).toHaveBeenCalledTimes(1);
    expect(goToPage).toHaveBeenCalledWith(3);
  });

  it("#538 aborts printing if active document changes mid-render", async () => {
    const origDocument = globalThis.document;
    const renderWait = deferred<void>();
    const printMock = vi.fn();
    const fakeIframe = {
      style: {},
      setAttribute: () => {},
      remove: () => {},
      contentDocument: { open: () => {}, write: () => {}, close: () => {} },
      contentWindow: { focus: () => {}, print: printMock },
    };
    globalThis.document = {
      createElement: (tag: string) =>
        tag === "canvas"
          ? { width: 0, height: 0, toDataURL: () => "data:image/png;base64,AA" }
          : fakeIframe,
      body: { appendChild: () => {} },
    } as unknown as Document;

    try {
      const adapterA: DocumentAdapter = {
        id: "a",
        name: "A",
        canHandle: (_mime, name) => name === "a.pdf",
        load: async () => makeDoc("A", 2),
        renderPage: async () => renderWait.promise,
        dispose: () => {},
      };
      const adapterB: DocumentAdapter = {
        id: "b",
        name: "B",
        canHandle: (_mime, name) => name === "b.pdf",
        load: async () => makeDoc("B", 2),
        renderPage: async () => {},
        dispose: () => {},
      };
      const engine = new Engine({ adapters: [adapterA, adapterB] });
      await engine.load(new File([new Uint8Array([1])], "a.pdf", { type: "application/pdf" }));

      const job = printDocumentHighDpi(engine);
      await engine.load(new File([new Uint8Array([2])], "b.pdf", { type: "application/pdf" }));
      renderWait.resolve();

      expect(await job).toBe(0);
      expect(printMock).not.toHaveBeenCalled();
    } finally {
      globalThis.document = origDocument;
    }
  });

  it("#539 stops removing annotations when document changes during applyPendingRedactions", async () => {
    const redactWait = deferred<{
      pagesModified: number;
      removedObjects: number;
      appliedRegions: number;
    }>();
    const removeB = vi.fn(async () => true);
    const pendingRedact: Annotation = {
      id: "shared",
      pageIndex: 0,
      rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
      color: { r: 0, g: 0, b: 0, a: 255 },
      author: null,
      createdAt: "2026-12-25T00:00:00.000Z",
      kind: { type: "redact", overlayText: null, applied: false },
    };
    const adapterA: DocumentAdapter = {
      id: "a",
      name: "A",
      canHandle: (_mime, name) => name === "a.pdf",
      load: async () => makeDoc("A", 1),
      renderPage: async () => {},
      dispose: () => {},
      listAnnotations: async () => [pendingRedact],
      getHistoryState: async () => ({ canUndo: false, canRedo: false }),
      applyRedactions: async () => redactWait.promise,
      removeAnnotation: vi.fn(async () => true),
    };
    const adapterB: DocumentAdapter = {
      id: "b",
      name: "B",
      canHandle: (_mime, name) => name === "b.pdf",
      load: async () => makeDoc("B", 1),
      renderPage: async () => {},
      dispose: () => {},
      listAnnotations: async () => [makeNote("shared", "B")],
      getHistoryState: async () => ({ canUndo: false, canRedo: false }),
      removeAnnotation: removeB,
    };

    const engine = new Engine({ adapters: [adapterA, adapterB] });
    const ctrl = new AnnotationController();
    await engine.load(new File([new Uint8Array([1])], "a.pdf", { type: "application/pdf" }));
    await ctrl.syncFromEngine(engine);

    const job = ctrl.applyPendingRedactions(engine);
    await Promise.resolve();
    ctrl.reset();
    await engine.load(new File([new Uint8Array([2])], "b.pdf", { type: "application/pdf" }));
    await ctrl.syncFromEngine(engine);
    redactWait.resolve({ pagesModified: 1, removedObjects: 1, appliedRegions: 1 });
    await job;

    expect(removeB).not.toHaveBeenCalled();
    expect(ctrl.annotations.map((a) => a.author)).toEqual(["B"]);
  });

  it("#541 ignores stale syncFromEngine response from previous document", async () => {
    const listA = deferred<Annotation[]>();
    const adapterA: DocumentAdapter = {
      id: "a",
      name: "A",
      canHandle: (_mime, name) => name === "a.pdf",
      load: async () => makeDoc("A", 1),
      renderPage: async () => {},
      dispose: () => {},
      listAnnotations: async () => listA.promise,
      getHistoryState: async () => ({ canUndo: true, canRedo: false }),
    };
    const adapterB: DocumentAdapter = {
      id: "b",
      name: "B",
      canHandle: (_mime, name) => name === "b.pdf",
      load: async () => makeDoc("B", 1),
      renderPage: async () => {},
      dispose: () => {},
      listAnnotations: async () => [makeNote("b1", "B")],
      getHistoryState: async () => ({ canUndo: false, canRedo: false }),
    };

    const engine = new Engine({ adapters: [adapterA, adapterB] });
    const ctrl = new AnnotationController();
    await engine.load(new File([new Uint8Array([1])], "a.pdf", { type: "application/pdf" }));
    const syncA = ctrl.syncFromEngine(engine);

    ctrl.reset();
    await engine.load(new File([new Uint8Array([2])], "b.pdf", { type: "application/pdf" }));
    await ctrl.syncFromEngine(engine);

    listA.resolve([makeNote("a1", "A")]);
    await syncA;

    expect(ctrl.annotations.map((a) => a.author)).toEqual(["B"]);
    expect(ctrl.history.canUndo).toBe(false);
  });

  it("#542 ignores delayed XFDF file read after switching documents", async () => {
    const { buildViewerShellProps } = await import("../src/controllers/viewer-shell-props.js");
    const importXfdf = vi.fn(async () => 1);
    const docA = makeDoc("A", 1);
    const docB = makeDoc("B", 1);
    let currentDoc = docA;
    const engine = { getState: () => ({ loaded: true, document: currentDoc }) } as VellumEngine;
    const props = buildViewerShellProps({
      engine,
      annotations: { tool: "select", annotations: [], history: { canUndo: false, canRedo: false } },
      importXfdf,
      emitError: () => {},
    } as never);

    const textWait = deferred<string>();
    const fakeEvent = {
      target: {
        files: [{ text: () => textWait.promise }],
        value: "a.xfdf",
      },
    } as unknown as Event;

    props.onImportXfdfFile(fakeEvent);
    currentDoc = docB;
    textWait.resolve("<xfdf>A</xfdf>");
    await Promise.resolve();
    await Promise.resolve();

    expect(importXfdf).not.toHaveBeenCalled();
  });

  it("#523 does not save A bytes into B snapshot during rapid A -> B -> C tab switches", async () => {
    const { VellumWorkspaceElement } = await import("../src/components/vellum-workspace.js");
    const el = new VellumWorkspaceElement();
    Object.defineProperty(el, "updateComplete", {
      value: Promise.resolve(true),
      configurable: true,
    });
    vi.spyOn(el, "requestUpdate").mockImplementation(() => {});
    const saveWait = deferred<Uint8Array>();
    const loadCalls: unknown[] = [];
    const document = makeDoc("A", 1);
    let request = 1;
    let source: unknown = new File([new Uint8Array([1])], "A.pdf", { type: "application/pdf" });
    const viewer = {
      getLoadEpoch: () => request,
      getEngine: () => ({
        getState: () => ({ loaded: source !== null, document: source ? document : null }),
        isDocumentDirty: () => true,
        listAnnotations: async () => [],
      }),
      getLastLoadedSource: () => source,
      saveDocument: vi.fn(() => saveWait.promise),
      loadDocument: vi.fn(async (src: unknown) => {
        request++;
        source = src;
        loadCalls.push(src);
      }),
      clearDocument: vi.fn(() => {
        request++;
        source = null;
      }),
    };
    vi.spyOn(el, "getViewerElement").mockReturnValue(viewer as never);

    const flush = () => new Promise((r) => setTimeout(r, 0));
    el["onPrimaryLoad"]({ currentTarget: viewer } as unknown as Event);
    const tabB = el.addTab("B", "/B.pdf");
    el.addTab("C", "/C.pdf");
    expect(viewer.saveDocument).toHaveBeenCalledTimes(1);
    saveWait.resolve(new Uint8Array([65, 65, 65]));
    await flush();
    await flush();

    el.selectTab(tabB.id);
    await flush();
    await flush();

    expect(loadCalls).toEqual(["/C.pdf", "/B.pdf"]);
  });
});
