import { getMessages } from "@vellum/core";
import { describe, expect, it, vi } from "vitest";
import { renderAnnotationToolbar } from "../src/components/annotation-toolbar.js";
import {
  clearActiveViewerHost,
  isActiveViewerForShortcut,
  setActiveViewerHost,
} from "../src/controllers/keyboard-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import { createViewerShellActions } from "../src/controllers/viewer-actions.js";
import { handleViewerSrcChange } from "../src/controllers/viewer-lifecycle.js";
import {
  computeVisiblePageNumber,
  ViewportScrollSync,
} from "../src/controllers/viewport-scroll.js";

function collectMarkupText(value: unknown): string {
  if (!value || typeof value !== "object") return String(value ?? "");
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  const record = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (Array.isArray(record.strings)) {
    return record.strings.join("") + (record.values?.map(collectMarkupText).join("") ?? "");
  }
  return "";
}

describe("UI viewer regressions", () => {
  it("#185: SearchController.clear() prevents late search results from restoring matches", async () => {
    const ctrl = new SearchController();
    let resolveSearch!: (val: {
      query: string;
      matches: Array<{ pageIndex: number; rects: [] }>;
    }) => void;
    const engine = {
      search: () =>
        new Promise((res) => {
          resolveSearch = res;
        }),
    };
    const onMatch = vi.fn();
    ctrl.query = "매출";
    const pending = ctrl.execute(engine as never, () => undefined, onMatch);

    ctrl.clear();
    resolveSearch({ query: "매출", matches: [{ pageIndex: 0, rects: [] }] });
    await pending;

    expect(ctrl.query).toBe("");
    expect(ctrl.total).toBe(0);
    expect(ctrl.hasSearched).toBe(false);
    expect(onMatch).not.toHaveBeenCalled();
  });

  it("#197/#560: redactMatches uses displayed matches only and notifies when 0 matches redacted", async () => {
    const search = new SearchController();
    search.setResult({
      query: "cat",
      matches: [
        {
          pageIndex: 0,
          text: "cat",
          rects: [{ left: 0.1, top: 0.2, width: 0.1, height: 0.03 }],
        },
      ],
    });
    const applyRedactions = vi
      .fn()
      .mockResolvedValue({ pagesModified: 0, removedObjects: 0, appliedRegions: 0 });
    const emitError = vi.fn();
    const refreshAfterChange = vi.fn();
    const supportsRedaction = vi.fn().mockReturnValue(true);
    const actions = createViewerShellActions({
      host: {} as HTMLElement,
      renderRoot: {} as HTMLElement,
      getEngine: () => ({ applyRedactions, supportsRedaction }) as never,
      getViewerState: () => undefined,
      getUi: () => ({ sidebarOpen: true, searchOpen: true, theme: "light" }),
      patch: () => undefined,
      renderer: {} as never,
      search,
      annotations: {} as never,
      loadDocument: async () => undefined,
      mergeDocument: async () => undefined,
      extractPages: async () => new Uint8Array(),
      saveDocument: async () => new Uint8Array(),
      exportXfdf: async () => "",
      importXfdf: async () => 0,
      applyRedactions: async () => ({ pagesModified: 0, removedObjects: 0, appliedRegions: 0 }),
      goToPage: () => undefined,
      runPageMutation: async () => undefined,
      refreshAfterChange,
      triggerRerender: () => undefined,
      emitError,
      emitMutation: () => undefined,
      handleAnnotStart: () => undefined,
      handleAnnotEnd: () => undefined,
      closeSignatureModal: () => undefined,
      toggleSignaturePanel: () => undefined,
      closeSignaturePanel: () => undefined,
      submitPassword: () => undefined,
      cancelPassword: () => undefined,
      requestUpdate: () => undefined,
    });

    supportsRedaction.mockReturnValueOnce(false);
    actions.redactMatches();
    expect(applyRedactions).not.toHaveBeenCalled();
    expect(emitError).not.toHaveBeenCalled();

    actions.redactMatches();
    await new Promise((r) => setTimeout(r, 0));

    expect(applyRedactions).toHaveBeenCalledWith([
      { pageIndex: 0, rect: { x: 0.1, y: 0.2, width: 0.1, height: 0.03 } },
    ]);
    expect(emitError).toHaveBeenCalledTimes(1);
    expect(refreshAfterChange).not.toHaveBeenCalled();

    // Changing query clears stale matches so redactMatches is a no-op (#560)
    search.setQuery("dog");
    actions.redactMatches();
    await new Promise((r) => setTimeout(r, 0));
    expect(applyRedactions).toHaveBeenCalledTimes(1);
  });

  it("#206, #207 & #306: skips duplicate initial src load, ignores initial empty mount, clears on non-empty->empty", () => {
    const loadDoc = vi.fn();
    const clearDoc = vi.fn();
    let initial: string | null = "/f/a.pdf";

    // Initial mount with empty src (prevSrc === undefined) must NOT clear (#306)
    handleViewerSrcChange(
      "",
      undefined,
      null,
      () => {
        initial = null;
      },
      loadDoc,
      clearDoc,
    );
    expect(loadDoc).not.toHaveBeenCalled();
    expect(clearDoc).not.toHaveBeenCalled();
    initial = "/f/a.pdf";

    // First updated() with same src as connectedCallback -> skipped
    handleViewerSrcChange(
      "/f/a.pdf",
      undefined,
      initial,
      () => {
        initial = null;
      },
      loadDoc,
      clearDoc,
    );
    expect(loadDoc).not.toHaveBeenCalled();
    expect(clearDoc).not.toHaveBeenCalled();

    // Switching from non-empty src to empty tab (#207) -> clears document
    handleViewerSrcChange(
      "",
      "/f/a.pdf",
      initial,
      () => {
        initial = null;
      },
      loadDoc,
      clearDoc,
    );
    expect(clearDoc).toHaveBeenCalledTimes(1);

    // Switching to a new src -> loads document
    handleViewerSrcChange(
      "/f/b.pdf",
      "",
      initial,
      () => {
        initial = null;
      },
      loadDoc,
      clearDoc,
    );
    expect(loadDoc).toHaveBeenCalledWith("/f/b.pdf");
  });

  it("#208: routes keyboard shortcuts only to the active viewer host in split view", () => {
    const viewerA = { isConnected: true } as unknown as HTMLElement;
    const viewerB = { isConnected: true } as unknown as HTMLElement;
    setActiveViewerHost(viewerB);

    const keyEvent = { key: "f", ctrlKey: true, composedPath: () => [] };
    expect(isActiveViewerForShortcut(viewerA, keyEvent)).toBe(false);
    expect(isActiveViewerForShortcut(viewerB, keyEvent)).toBe(true);

    // Direct composedPath hit overrides lastActiveViewerHost
    const directA = {
      key: "Delete",
      composedPath: () => [viewerA as unknown as EventTarget],
    };
    expect(isActiveViewerForShortcut(viewerA, directA)).toBe(true);
    clearActiveViewerHost(viewerB);
  });

  it("#2369 ignores scroll resets when all rows fit and resumes after resizing", () => {
    const listeners = new Map<string, () => void>();
    const viewport = {
      scrollTop: 0,
      scrollHeight: 900,
      clientHeight: 900,
      querySelectorAll: () =>
        [0, 1].map((i) => ({
          dataset: { page: String(i) },
          offsetHeight: 400,
          offsetTop: i * 450,
        })),
      addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    };
    const sync = new ViewportScrollSync();
    const detected: number[] = [];
    sync.attach(viewport as unknown as HTMLElement, (p) => detected.push(p));
    sync.lockTarget(2);
    listeners.get("scrollend")?.();
    expect(detected).toEqual([]);
    viewport.clientHeight = 420;
    listeners.get("scrollend")?.();
    expect(detected).toEqual([1]);
    sync.detach();
  });

  it("#209: ViewportScrollSync updates current page on scroll and suppresses goToPage jitter", () => {
    const listeners = new Map<string, () => void>();
    const slots = Array.from({ length: 6 }, (_, i) => ({
      dataset: { page: String(i) },
      offsetTop: i * 600,
      offsetHeight: 580,
    }));
    const viewport = {
      scrollTop: 0,
      clientHeight: 500,
      querySelectorAll: () => slots,
      addEventListener: (name: string, fn: () => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    } as unknown as HTMLElement;

    const detected: number[] = [];
    const sync = new ViewportScrollSync();
    sync.attach(viewport, (p) => detected.push(p));

    (viewport as { scrollTop: number }).scrollTop = 3000;
    expect(computeVisiblePageNumber(viewport)).toBe(6);
    listeners.get("scroll")?.();
    expect(detected).toEqual([6]);

    sync.lockTarget(2);
    (viewport as { scrollTop: number }).scrollTop = 1800;
    listeners.get("scroll")?.();
    expect(detected).toEqual([6]);

    (viewport as { scrollTop: number }).scrollTop = 600;
    listeners.get("scroll")?.();
    expect(detected).toEqual([6, 2]);
    sync.detach();
  });

  it("#211: disables non-select annotation tools when annotationsSupported is false", () => {
    const tpl = renderAnnotationToolbar({
      tool: "select",
      noteText: "",
      stampPreset: "APPROVED",
      history: { canUndo: false, canRedo: false, undoCount: 0, redoCount: 0 },
      hasSelection: false,
      pendingRedactionCount: 0,
      redacting: false,
      annotationsSupported: false,
      messages: getMessages("en").ui,
      onSelectTool: () => undefined,
      onStampPresetChange: () => undefined,
      onAddWatermark: () => undefined,
      onNoteTextChange: () => undefined,
      onUndo: () => undefined,
      onRedo: () => undefined,
      onDelete: () => undefined,
      onApplyRedactions: () => undefined,
      onExportXfdf: () => undefined,
      onImportXfdfClick: () => undefined,
      onImportXfdfFile: () => undefined,
    });
    const markup = collectMarkupText(tpl);
    expect(markup).toContain("?disabled=");
  });
});
