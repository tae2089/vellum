import { type Annotation, getMessages, type ViewerState } from "@vellum-sdk/core";
import { nothing, type TemplateResult } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRecoveryBanner } from "../src/components/recovery-banner.js";
import {
  type DraftRecord,
  type DraftStore,
  MAX_DRAFT_BYTES,
} from "../src/controllers/draft-storage.js";
import { type RecoveryHost, ViewerRecoveryController } from "../src/controllers/viewer-recovery.js";

function createMemoryStore(initial?: DraftRecord): DraftStore & { map: Map<string, DraftRecord> } {
  const map = new Map<string, DraftRecord>();
  if (initial) map.set("latest", initial);
  return {
    map,
    read: vi.fn(async (key: string) => map.get(key) ?? null),
    write: vi.fn(async (key: string, record: DraftRecord) => {
      map.set(key, record);
    }),
    remove: vi.fn(async (key: string) => {
      map.delete(key);
    }),
  };
}

function makeAnnotation(id: string): Annotation {
  return {
    id,
    pageIndex: 0,
    rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 },
    color: { r: 220, g: 38, b: 38, a: 255 },
    author: null,
    createdAt: "2026-01-01T00:00:00Z",
    kind: { type: "stamp", label: "OK" },
  };
}

function createFakeHost(
  overrides: Partial<{
    warnOnUnload: boolean;
    autoRecover: boolean;
    src: string;
    dirty: boolean;
    canUndo: boolean;
    bytes: Uint8Array;
    annotations: Annotation[];
    currentPage: number;
    zoom: number;
    rotation: 0 | 90 | 180 | 270;
    hasDoc: boolean;
  }> = {},
) {
  const listeners = new Set<(next: ViewerState) => void>();
  const target = new EventTarget();
  let dirty = overrides.dirty ?? false;
  let canUndo = overrides.canUndo ?? false;
  let editRevision = dirty ? 1 : 0;
  const annotations = [...(overrides.annotations ?? [])];
  const state: ViewerState = {
    loaded: overrides.hasDoc ?? true,
    loading: false,
    errorCode: null,
    errorMessage: null,
    currentPage: overrides.currentPage ?? 1,
    totalPages: 2,
    zoom: overrides.zoom ?? 1,
    rotation: overrides.rotation ?? 0,
    document:
      overrides.hasDoc === false
        ? null
        : {
            title: "sample.pdf",
            mimeType: "application/pdf",
            pageCount: 2,
            pages: [],
            warnings: [],
          },
  } as unknown as ViewerState;

  const engine = {
    getState: () => state,
    isDocumentDirty: () => dirty,
    getEditRevision: () => editRevision,
    getOpeningRevision: () => 0,
    getDocumentGeneration: () => 1,
    getPendingEdits: () => null,
    saveDocument: vi.fn(async () => overrides.bytes ?? new Uint8Array([1, 2, 3, 4])),
    listAnnotations: vi.fn(async () => [...annotations]),
    addAnnotation: vi.fn(async (a: Annotation) => {
      annotations.push(a);
    }),
    clearAnnotations: vi.fn(async () => {
      annotations.length = 0;
    }),
    subscribe: (fn: (next: ViewerState) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };

  const host = Object.assign(target, {
    warnOnUnload: overrides.warnOnUnload ?? true,
    autoRecover: overrides.autoRecover ?? false,
    src: overrides.src ?? "",
    locale: "ko" as const,
    viewerState: state,
    isConnected: true,
    annotations: { history: { canUndo, canRedo: false } },
    getEngine: () => engine,
    loadDocument: vi.fn(async (source: unknown) => {
      if (source instanceof File) {
        state.document = {
          title: source.name,
          mimeType: source.type || "application/pdf",
          pageCount: 2,
          pages: [],
          warnings: [],
        } as unknown as ViewerState["document"];
        state.loaded = true;
      }
    }),
    goToPage: vi.fn((p: number) => {
      state.currentPage = p;
    }),
    syncAnnotations: vi.fn(async () => {}),
    requestUpdate: vi.fn(),
  }) as unknown as RecoveryHost;

  return {
    host,
    engine,
    emitState: (patch?: Partial<ViewerState>, nextDirty?: boolean, nextCanUndo?: boolean) => {
      if (patch) Object.assign(state, patch);
      if (nextDirty !== undefined) {
        dirty = nextDirty;
        editRevision = nextDirty ? editRevision + 1 : 0;
      }
      if (nextCanUndo !== undefined) {
        canUndo = nextCanUndo;
        (host.annotations as { history: { canUndo: boolean } }).history.canUndo = nextCanUndo;
      }
      for (const fn of listeners) fn({ ...state });
    },
  };
}

function collectText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) return value.map(collectText).join("");
  const tpl = value as Partial<TemplateResult>;
  if (Array.isArray(tpl.strings) && Array.isArray(tpl.values)) {
    return tpl.strings.join("") + tpl.values.map(collectText).join("");
  }
  return Object.values(value).map(collectText).join("");
}

describe("ViewerRecoveryController", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("prompts on beforeunload only when warnOnUnload is enabled and edits exist", () => {
    const store = createMemoryStore();
    const { host, emitState } = createFakeHost({ warnOnUnload: true, dirty: false });
    const win = new EventTarget() as unknown as Window;
    const ctrl = new ViewerRecoveryController(host, { store, targetWindow: win, debounceMs: 50 });
    ctrl.attach();

    const cleanEvent = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    win.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    emitState(undefined, true);
    const dirtyEvent = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    win.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    host.warnOnUnload = false;
    const disabledEvent = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    win.dispatchEvent(disabledEvent);
    expect(disabledEvent.defaultPrevented).toBe(false);

    host.warnOnUnload = true;
    ctrl.detach();
    const detachedEvent = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    win.dispatchEvent(detachedEvent);
    expect(detachedEvent.defaultPrevented).toBe(false);
  });

  it("saves drafts debounced when autoRecover is true, skips oversized files, and clears on save", async () => {
    const store = createMemoryStore();
    const ann = makeAnnotation("a1");
    const { host, emitState } = createFakeHost({
      autoRecover: false,
      dirty: true,
      canUndo: true,
      annotations: [ann],
      currentPage: 2,
      zoom: 1.5,
      rotation: 90,
    });
    const win = new EventTarget() as unknown as Window;
    const ctrl = new ViewerRecoveryController(host, { store, targetWindow: win, debounceMs: 50 });
    ctrl.attach();

    emitState(undefined, true, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(store.write).not.toHaveBeenCalled();

    host.autoRecover = true;
    emitState(undefined, true, true);
    await vi.advanceTimersByTimeAsync(60);
    expect(store.write).toHaveBeenCalledTimes(1);
    const saved = store.map.get("latest");
    expect(saved?.fileName).toBe("sample.pdf");
    expect(saved?.currentPage).toBe(2);
    expect(saved?.zoom).toBe(1.5);
    expect(saved?.rotation).toBe(90);
    expect(saved?.annotations).toEqual([ann]);

    host.dispatchEvent(
      new CustomEvent("vellum-pdf-save", { detail: { bytes: new Uint8Array([1]) } }),
    );
    await Promise.resolve();
    expect(store.remove).toHaveBeenCalledWith("latest");

    // Oversized file should be skipped
    const huge = createFakeHost({
      autoRecover: true,
      dirty: true,
      bytes: new Uint8Array(MAX_DRAFT_BYTES + 1),
    });
    const hugeStore = createMemoryStore();
    const hugeCtrl = new ViewerRecoveryController(huge.host, {
      store: hugeStore,
      targetWindow: win,
      debounceMs: 50,
    });
    hugeCtrl.attach();
    huge.emitState(undefined, true);
    await vi.advanceTimersByTimeAsync(60);
    expect(hugeStore.write).not.toHaveBeenCalled();
    hugeCtrl.detach();
    ctrl.detach();
  });

  it("exposes pending draft on connect/toggle, restores viewport+annotations, and discards cleanly", async () => {
    const ann = makeAnnotation("r1");
    const store = createMemoryStore({
      fileName: "report.pdf",
      mimeType: "application/pdf",
      bytes: new Uint8Array([37, 80, 68, 70]),
      annotations: [ann],
      currentPage: 2,
      zoom: 1.25,
      rotation: 0,
      savedAt: Date.now(),
    });
    const { host, engine } = createFakeHost({ autoRecover: false, hasDoc: false });
    const win = new EventTarget() as unknown as Window;
    const ctrl = new ViewerRecoveryController(host, { store, targetWindow: win, debounceMs: 50 });
    ctrl.attach();
    await Promise.resolve();
    expect(ctrl.getBannerProps().recoveryDraftName).toBeUndefined();

    host.autoRecover = true;
    ctrl.syncAutoRecover(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(ctrl.getBannerProps().recoveryDraftName).toBe("report.pdf");

    await ctrl.restoreDraft();
    expect(host.loadDocument).toHaveBeenCalledTimes(1);
    expect(engine.addAnnotation).toHaveBeenCalledWith(ann);
    expect(host.syncAnnotations).toHaveBeenCalledTimes(1);
    expect(host.goToPage).toHaveBeenCalledWith(2);
    expect(ctrl.getBannerProps().recoveryDraftName).toBeUndefined();

    // Discard flow
    store.map.set("latest", {
      fileName: "old.pdf",
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2]),
      annotations: [],
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      savedAt: Date.now(),
    });
    host.viewerState.document = null;
    await ctrl.checkPendingDraft();
    expect(ctrl.getBannerProps().recoveryDraftName).toBe("old.pdf");
    await ctrl.discardDraft();
    expect(store.remove).toHaveBeenCalledWith("latest");
    expect(ctrl.getBannerProps().recoveryDraftName).toBeUndefined();

    // Manual document load clears banner
    store.map.set("latest", {
      fileName: "stale.pdf",
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2]),
      annotations: [],
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      savedAt: Date.now(),
    });
    await ctrl.checkPendingDraft();
    expect(ctrl.getBannerProps().recoveryDraftName).toBe("stale.pdf");
    host.dispatchEvent(new CustomEvent("document-load"));
    expect(ctrl.getBannerProps().recoveryDraftName).toBeUndefined();
    ctrl.detach();
  });
});

describe("renderRecoveryBanner", () => {
  it("renders localized prompt and actions only when draftName is set", () => {
    const messages = getMessages("ko").ui;
    expect(renderRecoveryBanner({ messages })).toBe(nothing);

    const tpl = renderRecoveryBanner({
      draftName: "contract.pdf",
      messages,
      onRestore: () => {},
      onDiscard: () => {},
    });
    const text = collectText(tpl);
    expect(text).toContain("contract.pdf");
    expect(text).toContain("restore-draft");
    expect(text).toContain("discard-draft");
    expect(text).toContain("복구");
    expect(text).toContain("버리기");
  });
});
