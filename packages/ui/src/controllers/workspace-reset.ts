import type { Annotation, DocumentSource } from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { WorkspacePane } from "./workspace-pane.js";
import type { WorkspaceState, WorkspaceTab } from "./workspace-state.js";
import {
  isModifiedSnapshot,
  recoveryOnly,
  type WorkspaceTabSnapshot,
} from "./workspace-tab-snapshot.js";

type PaneName = "primary" | "secondary";
type Snapshot = WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>;

/** Data the host can persist before a session ends. Restoration passwords stay private. */
export interface WorkspaceChange {
  tabId: string;
  title: string;
  pane: PaneName | "inactive";
  source: DocumentSource;
  annotations: Annotation[];
}

export type WorkspaceResetOptions =
  | { discardChanges: true; save?: never }
  | {
      discardChanges?: false;
      save?: (changes: readonly WorkspaceChange[]) => boolean | Promise<boolean>;
    };

function copySource(source: DocumentSource): DocumentSource {
  if (source instanceof URL) return new URL(source.href);
  if (source instanceof Uint8Array) return new Uint8Array(source);
  if (source instanceof ArrayBuffer) return source.slice(0);
  return source; // File, Blob and string are immutable.
}

function change(
  tab: WorkspaceTab,
  pane: WorkspaceChange["pane"],
  source: DocumentSource,
  annotations: Annotation[],
): WorkspaceChange {
  return {
    tabId: tab.id,
    title: tab.title,
    pane,
    source: copySource(source),
    annotations: structuredClone(annotations),
  };
}

/** Capture host exports without overriding the engine's normal save restrictions. */
async function liveChange(
  viewer: VellumViewerElement,
  tab: WorkspaceTab,
  pane: PaneName,
): Promise<WorkspaceChange | null> {
  const engine = viewer.getEngine();
  const original = viewer.getLastLoadedSource();
  if (!original || recoveryOnly(original)) return null;
  const [annotations, bytes] = await Promise.all([
    engine.listAnnotations(),
    engine.isDocumentDirty() ? viewer.saveDocument() : null,
  ]);
  if (!bytes) return change(tab, pane, original, annotations);
  const source = new File(
    [new Uint8Array(bytes)],
    original instanceof File ? original.name : tab.title,
    {
      type: engine.getState().document?.mimeType,
    },
  );
  return change(tab, pane, source, annotations);
}

function watchViewer(viewer: VellumViewerElement | null) {
  if (!viewer) return () => true;
  const engine = viewer.getEngine();
  const document = engine.getState().document;
  const revision = engine.getEditRevision();
  const request = viewer.getLoadEpoch();
  return () =>
    viewer.getEngine() === engine &&
    !engine.getState().loading &&
    !viewer.isRestoringSnapshot?.() &&
    !engine.getPendingEdits() &&
    request === viewer.getLoadEpoch() &&
    document === engine.getState().document &&
    revision === engine.getEditRevision();
}

const names = ["primary", "secondary"] as const;

export class WorkspaceReset {
  private saving: symbol | null = null;

  constructor(
    private readonly ws: WorkspaceState,
    private readonly panes: Record<PaneName, WorkspacePane>,
    private readonly viewer: (name: PaneName) => VellumViewerElement | null,
    private readonly sources: Map<string, Snapshot>,
  ) {}

  hasUnsavedChanges(): boolean {
    for (const name of names) {
      if (this.panes[name].hasUnsavedChanges()) return true;
      const engine = this.viewer(name)?.getEngine();
      if (engine?.isDocumentDirty() || engine?.getPendingEdits()) return true;
    }
    return Array.from(this.sources.values()).some(isModifiedSnapshot);
  }

  private guard(token: symbol) {
    const { tabs, activeTabId, secondaryTabId, splitMode } = this.ws;
    const checks = names.map((name) => {
      const viewer = this.viewer(name);
      const current = watchViewer(viewer);
      return () => !this.panes[name].saving && viewer === this.viewer(name) && current();
    });
    return () =>
      this.saving === token &&
      tabs === this.ws.tabs &&
      activeTabId === this.ws.activeTabId &&
      secondaryTabId === this.ws.secondaryTabId &&
      splitMode === this.ws.splitMode &&
      checks.every((check) => check());
  }

  private async collect(current: () => boolean): Promise<WorkspaceChange[] | null> {
    const changes: WorkspaceChange[] = [];
    for (const name of names) {
      const viewer = this.viewer(name);
      const pane = this.panes[name];
      if (!pane.hasUnsavedChanges() && !viewer?.getEngine().isDocumentDirty()) continue;
      const id = name === "primary" ? this.ws.activeTabId : this.ws.secondaryTabId;
      const tab = this.ws.getTab(id);
      if (!viewer || !tab || !pane.owns(viewer, id)) return null;
      const entry = await liveChange(viewer, tab, name);
      if (!entry || !current()) return null;
      changes.push(entry);
    }
    return this.includeInactive(changes, current);
  }

  private async includeInactive(
    changes: WorkspaceChange[],
    current: () => boolean,
  ): Promise<WorkspaceChange[] | null> {
    for (const [id, value] of this.sources) {
      if (!isModifiedSnapshot(value)) continue;
      // The primary may have left its divergent version behind while the secondary stayed open.
      const covered = changes.some(
        (entry) =>
          entry.tabId === id &&
          (entry.pane === "primary" || !this.panes.secondary.hasNewerPrimary(id)),
      );
      if (covered) continue;
      const tab = this.ws.getTab(id);
      const saved = await value;
      if (!current() || !tab || !saved.source || saved.incomplete) return null;
      if (recoveryOnly(saved.source)) return null;
      changes.push(change(tab, "inactive", saved.source, saved.annotations));
    }
    return changes;
  }

  /** Guard every asynchronous boundary, including the host's own storage operation. */
  async run(options: WorkspaceResetOptions, clear: () => void): Promise<boolean> {
    if (options.discardChanges === true && options.save !== undefined) return false;
    if (options.discardChanges === true || !this.hasUnsavedChanges()) {
      this.saving = null;
      clear();
      return true;
    }
    if (!options.save || this.saving) return false;
    const token = Symbol();
    this.saving = token;
    try {
      const current = this.guard(token);
      if (!current()) return false;
      const changes = await this.collect(current);
      if (!changes?.length || !current()) return false;
      if ((await options.save(changes)) !== true || !current()) return false;
    } catch {
      return false;
    } finally {
      if (this.saving === token) this.saving = null;
    }
    clear();
    return true;
  }
}
