import type { DocumentSource, VellumEngine, ViewerState } from "@vellum-sdk/core";
import { hasFileEdits } from "./document-io.js";
import {
  createIndexedDbDraftStore,
  DRAFT_KEY,
  type DraftRecord,
  type DraftStore,
  MAX_DRAFT_BYTES,
} from "./draft-storage.js";

export interface RecoveryHost extends EventTarget {
  src: string;
  warnOnUnload?: boolean;
  autoRecover?: boolean;
  viewerState?: ViewerState;
  isConnected?: boolean;
  annotations?: { history?: { canUndo?: boolean } };
  getEngine(): VellumEngine;
  loadDocument(source: DocumentSource): Promise<void>;
  goToPage(page: number): void;
  syncAnnotations(): Promise<void>;
  requestUpdate?(): void;
}

export interface RecoveryBannerPropsState {
  recoveryDraftName?: string;
  onRestoreDraft?: () => void;
  onDiscardDraft?: () => void;
}

export interface RecoveryOptions {
  store?: DraftStore;
  targetWindow?: Window | null;
  debounceMs?: number;
  getLastSource?: () => DocumentSource | undefined;
}

const DEFAULT_DEBOUNCE_MS = 800;

export function hasUnsavedEditsSync(host: RecoveryHost): boolean {
  try {
    const engine = host.getEngine();
    if (!engine?.getState?.().document) return false;
    return (
      engine.isDocumentDirty() ||
      hasFileEdits(engine) ||
      Boolean(host.annotations?.history?.canUndo)
    );
  } catch {
    return false;
  }
}

async function readSourceBytes(source: DocumentSource | undefined): Promise<Uint8Array | null> {
  if (!source) return null;
  if (source instanceof Uint8Array) return new Uint8Array(source);
  if (source instanceof ArrayBuffer) return new Uint8Array(source.slice(0));
  if (typeof Blob !== "undefined" && source instanceof Blob) {
    return new Uint8Array(await source.arrayBuffer());
  }
  return null;
}

function resolveFileName(host: RecoveryHost, source: DocumentSource | undefined): string {
  const title = host.getEngine().getState().document?.title;
  if (title) return title;
  if (typeof File !== "undefined" && source instanceof File && source.name) return source.name;
  return "document.pdf";
}

export class ViewerRecoveryController {
  private readonly store: DraftStore;
  private readonly win: Window | null;
  private readonly debounceMs: number;
  private getLastSource: () => DocumentSource | undefined;
  private unsubscribeEngine: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pendingDraft: DraftRecord | null = null;
  private attached = false;
  private restoring = false;

  constructor(
    private readonly host: RecoveryHost,
    options: RecoveryOptions = {},
  ) {
    this.store = options.store ?? createIndexedDbDraftStore();
    this.win =
      options.targetWindow !== undefined ? options.targetWindow : (globalThis.window ?? null);
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.getLastSource = options.getLastSource ?? (() => undefined);
  }

  setLastSourceReader(reader: () => DocumentSource | undefined): void {
    this.getLastSource = reader;
  }

  private readonly onBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!hasUnsavedEditsSync(this.host)) return;
    if (this.host.autoRecover) void this.saveDraftNow();
    if (this.host.warnOnUnload !== false) {
      event.preventDefault();
      event.returnValue = "";
    }
  };

  private readonly onPdfSaved = (): void => {
    this.cancelTimer();
    void this.store.remove(DRAFT_KEY);
  };

  private readonly onDocumentLoad = (): void => {
    if (this.restoring || !this.pendingDraft) return;
    this.pendingDraft = null;
    this.host.requestUpdate?.();
  };

  attach(): void {
    if (this.attached) this.detach();
    this.attached = true;
    this.win?.addEventListener("beforeunload", this.onBeforeUnload);
    this.host.addEventListener("vellum-pdf-save", this.onPdfSaved);
    this.host.addEventListener("document-load", this.onDocumentLoad);
    try {
      const engine = this.host.getEngine();
      this.unsubscribeEngine = engine.subscribe(() => {
        if (this.host.autoRecover && hasUnsavedEditsSync(this.host)) this.scheduleSave();
      });
    } catch {
      this.unsubscribeEngine = null;
    }
    if (this.host.autoRecover) void this.checkPendingDraft();
  }

  detach(): void {
    this.attached = false;
    this.cancelTimer();
    this.win?.removeEventListener("beforeunload", this.onBeforeUnload);
    this.host.removeEventListener("vellum-pdf-save", this.onPdfSaved);
    this.host.removeEventListener("document-load", this.onDocumentLoad);
    this.unsubscribeEngine?.();
    this.unsubscribeEngine = null;
  }

  syncAutoRecover(enabled: boolean): void {
    if (!enabled) {
      this.cancelTimer();
      if (this.pendingDraft) {
        this.pendingDraft = null;
        this.host.requestUpdate?.();
      }
      return;
    }
    void this.checkPendingDraft();
    if (hasUnsavedEditsSync(this.host)) this.scheduleSave();
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleSave(): void {
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.saveDraftNow();
    }, this.debounceMs);
  }

  async saveDraftNow(): Promise<void> {
    if (!this.host.autoRecover || !hasUnsavedEditsSync(this.host)) return;
    try {
      const engine = this.host.getEngine();
      const state = engine.getState();
      const doc = state.document;
      if (!doc) return;
      const source = this.getLastSource();
      const bytes = engine.isDocumentDirty()
        ? await engine.saveDocument()
        : ((await readSourceBytes(source)) ?? (await engine.saveDocument()));
      if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_DRAFT_BYTES) return;
      const annotations = await engine.listAnnotations();
      await this.store.write(DRAFT_KEY, {
        fileName: resolveFileName(this.host, source),
        mimeType: doc.mimeType || "application/pdf",
        bytes: new Uint8Array(bytes),
        annotations,
        currentPage: state.currentPage,
        zoom: state.zoom,
        rotation: state.rotation,
        savedAt: Date.now(),
      });
    } catch {
      // Best-effort draft persistence must never interrupt editing.
    }
  }

  async checkPendingDraft(): Promise<void> {
    if (!this.host.autoRecover || this.host.src || this.host.viewerState?.document) return;
    const draft = await this.store.read(DRAFT_KEY);
    if (!draft || !this.host.autoRecover || this.host.viewerState?.document) return;
    this.pendingDraft = draft;
    this.host.requestUpdate?.();
  }

  async restoreDraft(): Promise<void> {
    const draft = this.pendingDraft ?? (await this.store.read(DRAFT_KEY));
    if (!draft) return;
    this.restoring = true;
    this.pendingDraft = null;
    this.host.requestUpdate?.();
    try {
      const file = new File([new Uint8Array(draft.bytes)], draft.fileName, {
        type: draft.mimeType,
      });
      await this.host.loadDocument(file);
      const engine = this.host.getEngine();
      if (draft.annotations.length > 0) {
        const existing = await engine.listAnnotations();
        const existingIds = new Set(existing.map((a) => a.id));
        let added = false;
        for (const annot of draft.annotations) {
          if (!existingIds.has(annot.id)) {
            await engine.addAnnotation(annot);
            added = true;
          }
        }
        if (added) await this.host.syncAnnotations();
      }
      if (draft.currentPage > 1) this.host.goToPage(draft.currentPage);
      engine.setZoom?.(draft.zoom);
      const steps = ((draft.rotation % 360) + 360) % 360;
      for (let d = 0; d < steps; d += 90) engine.rotateClockwise?.();
    } finally {
      this.restoring = false;
      this.host.requestUpdate?.();
    }
  }

  async discardDraft(): Promise<void> {
    this.cancelTimer();
    this.pendingDraft = null;
    await this.store.remove(DRAFT_KEY);
    this.host.requestUpdate?.();
  }

  getBannerProps(): RecoveryBannerPropsState {
    if (!this.pendingDraft) return {};
    return {
      recoveryDraftName: this.pendingDraft.fileName,
      onRestoreDraft: () => void this.restoreDraft(),
      onDiscardDraft: () => void this.discardDraft(),
    };
  }
}

const controllers = new WeakMap<object, ViewerRecoveryController>();

export function attachViewerRecovery(
  host: RecoveryHost,
  rt: { lastLoaded: { source: DocumentSource } | null },
): void {
  let ctrl = controllers.get(host);
  if (!ctrl) {
    ctrl = new ViewerRecoveryController(host, {
      getLastSource: () => rt.lastLoaded?.source,
    });
    controllers.set(host, ctrl);
  } else {
    ctrl.setLastSourceReader(() => rt.lastLoaded?.source);
  }
  ctrl.attach();
}

export function detachViewerRecovery(host: RecoveryHost): void {
  controllers.get(host)?.detach();
}

export function syncViewerRecovery(host: RecoveryHost, changed: Map<string, unknown>): void {
  if (!changed.has("autoRecover")) return;
  controllers.get(host)?.syncAutoRecover(Boolean(host.autoRecover));
}

export function getViewerRecoveryBannerProps(host: object): RecoveryBannerPropsState {
  return controllers.get(host)?.getBannerProps() ?? {};
}
