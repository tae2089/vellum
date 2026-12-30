import type { DocumentSource } from "@vellum-sdk/core";
import type { VellumViewerElement, ViewerTheme } from "../vellum-viewer.js";
import type { WorkspaceTab } from "./workspace-state.js";
import {
  captureStableSnapshot,
  isModifiedSnapshot,
  restorePaneDocument,
  type WorkspaceProblem,
  type WorkspaceTabSnapshot,
} from "./workspace-tab-snapshot.js";
import { resetView } from "./workspace-view.js";

type Sources = Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>;
type Binding = {
  viewer: VellumViewerElement;
  tabId: string;
  source: DocumentSource;
  mirrored: boolean;
  revision: number;
  modified: boolean;
  primaryChanged: boolean;
  direct: boolean;
};

function revision(viewer: VellumViewerElement): number {
  return viewer.getEngine().getEditRevision?.() ?? 0;
}

/** Selection changes immediately. Ownership follows once the document and annotations are ready. */
export class WorkspacePane {
  private owner: Binding | null = null;
  private pending: {
    snapshot: Promise<WorkspaceTabSnapshot>;
    saved: Promise<boolean>;
  } | null = null;
  private readonly blocked = new WeakSet<VellumViewerElement>();
  // A capture belongs to just this pane and this open tab. A file replacement,
  // tab close or reset drops its key, even when the next PDF has identical ids.
  private readonly replyDrafts = new WeakMap<Promise<WorkspaceTabSnapshot>, Map<string, string>>();

  private generation = 0;
  private previousRequest = -1;
  private automaticRequest = -1;
  private changedDuringRestore = false;

  get saving(): Promise<boolean> | null {
    return this.pending?.saved ?? null;
  }

  get source(): DocumentSource | null {
    return this.owner?.source ?? null;
  }

  /** Keep the open document, but let it belong to another tab from now on. */
  moveTo(tabId: string): void {
    if (!this.owner) return;
    this.target = tabId;
    this.owner.tabId = tabId;
  }

  private allowEditing(viewer: VellumViewerElement): void {
    if (this.blocked.delete(viewer)) viewer.inert = false;
  }

  constructor(
    private target = "",
    private readonly report?: (tabId: string, problem: WorkspaceProblem) => void,
    private readonly stay?: (tabId: string) => boolean,
  ) {}

  reset(target: string): void {
    this.pending = null;
    this.select(target, null);
  }

  preserveOnDisconnect(): void {
    const owner = this.owner;
    if (owner && this.hasUnsavedChanges()) owner.modified = true;
  }

  hasUnsavedChanges(): boolean {
    if (this.pending && isModifiedSnapshot(this.pending.snapshot)) return true;
    const owner = this.owner;
    if (!owner || owner.source !== owner.viewer.getLastLoadedSource()) return false;
    return (
      owner.modified || (owner.viewer.getEngine().getState().loaded && this.edited(owner.tabId))
    );
  }

  select(tabId: string, viewer: VellumViewerElement | null): () => boolean {
    this.target = tabId;
    this.changedDuringRestore = false;
    this.owner = null;
    // A viewer created by the upcoming Lit render starts at request zero.
    this.previousRequest = viewer?.getLoadEpoch() ?? 0;
    this.automaticRequest = -1;
    const generation = ++this.generation;
    return () => this.generation === generation;
  }

  /** A direct file selection supersedes pending restoration, even for the same file. */
  onLoad(viewer: VellumViewerElement, tabId: string): boolean {
    const source = viewer.getLastLoadedSource();
    const request = viewer.getLoadEpoch();
    if (
      !source ||
      this.target !== tabId ||
      request === this.previousRequest ||
      request === this.automaticRequest
    )
      return false;
    this.generation++;
    this.allowEditing(viewer);
    if (
      viewer.isRestoringSnapshot?.() &&
      this.owner?.viewer === viewer &&
      this.owner.tabId === tabId
    ) {
      this.owner.source = source;
      this.owner.revision = revision(viewer);
      return false;
    }
    this.owner = {
      viewer,
      tabId,
      source,
      mirrored: false,
      revision: revision(viewer),
      modified: false,
      primaryChanged: false,
      direct: true,
    };
    return true;
  }

  owns(viewer: VellumViewerElement, tabId: string): boolean {
    const owner = this.owner;
    if (!owner || owner.tabId !== tabId || owner.viewer !== viewer) return false;
    const state = viewer.getEngine().getState();
    return state.loaded && !state.loading && owner.source === viewer.getLastLoadedSource();
  }

  edited(tabId: string): boolean {
    const owner = this.owner;
    return (
      !!owner &&
      owner.tabId === tabId &&
      (owner.revision !== revision(owner.viewer) || !!owner.viewer.getEngine().getPendingEdits?.())
    );
  }

  /** Record the baseline before copying to the other pane. */
  checkpoint(tabId: string, afterSave?: Promise<boolean>): void {
    const owner = this.owner;
    if (!owner || owner.tabId !== tabId) return;
    const before = revision(owner.viewer);
    const commit = (saved: boolean) => {
      if (!saved || this.owner !== owner) return;
      // Copying edits between panes only moves the conflict baseline, not the user's save point.
      owner.modified ||= owner.revision !== before;
      owner.revision = before;
      owner.direct = false;
    };
    if (afterSave) void afterSave.then(commit);
    else commit(true);
  }

  primaryMovedOn(tabId: string): void {
    if (this.owner?.tabId === tabId) this.owner.primaryChanged = true;
    else if (this.target === tabId) this.changedDuringRestore = true;
  }

  hasNewerPrimary(tabId: string): boolean {
    return this.owner?.tabId === tabId && this.owner.primaryChanged;
  }

  shouldShare(tabId: string): boolean {
    const owner = this.owner;
    return (
      !!owner &&
      owner.tabId === tabId &&
      !owner.primaryChanged &&
      (owner.direct || this.edited(tabId))
    );
  }

  capture(
    viewer: VellumViewerElement | null,
    tab: WorkspaceTab | undefined,
    sources: Sources,
    activeId?: string,
  ): boolean {
    if (!viewer || !tab || !this.owns(viewer, tab.id)) return false;
    // An untouched secondary copy must never replace newer edits in the primary pane.
    if (
      activeId !== undefined &&
      !this.edited(tab.id) &&
      (this.owner?.mirrored || this.owner?.primaryChanged || activeId === tab.id)
    )
      return false;
    const owner = this.owner;
    const request = viewer.getLoadEpoch();
    const modified = !!owner && (owner.modified || owner.revision !== revision(viewer));
    const snap = captureStableSnapshot(
      viewer,
      viewer.getLastLoadedSource(),
      tab.title,
      (problem) => {
        if (this.pending?.snapshot === snap && sources.get(tab.id) === snap)
          this.report?.(tab.id, problem);
      },
      modified,
    );
    if (viewer.replyDrafts?.size) this.replyDrafts.set(snap, new Map(viewer.replyDrafts));
    sources.set(tab.id, snap);
    const saved = snap.then((snapshot) => {
      if (this.pending?.snapshot !== snap) return false;
      this.pending = null;
      if (!snapshot.incomplete) return true;
      // Leave the live worker intact on failure. A later direct load takes priority.
      if (
        sources.get(tab.id) === snap &&
        viewer.getLoadEpoch() === request &&
        this.stay?.(tab.id)
      ) {
        this.select(tab.id, viewer);
        this.owner = owner;
      }
      return false;
    });
    this.pending = { snapshot: snap, saved };
    return true;
  }

  private bindRestored(
    viewer: VellumViewerElement,
    tabId: string,
    binding: Pick<Binding, "source" | "mirrored" | "modified">,
    captured: WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot> | undefined,
  ): void {
    this.owner = {
      ...binding,
      viewer,
      tabId,
      revision: revision(viewer),
      primaryChanged: this.changedDuringRestore,
      direct: false,
    };
    if (binding.mirrored || !(captured instanceof Promise)) return;
    const drafts = this.replyDrafts.get(captured);
    if (!drafts) return;
    this.replyDrafts.delete(captured);
    for (const [id, text] of drafts) {
      if (!viewer.replyDrafts.has(id)) viewer.replyDrafts.set(id, text);
    }
    viewer.requestUpdate();
  }

  async restore(
    viewer: VellumViewerElement,
    getPrimary: (() => VellumViewerElement | null) | null,
    tab: WorkspaceTab,
    activeId: string,
    sources: Sources,
    current: () => boolean,
    clear: boolean,
    defaultTheme: ViewerTheme = "light",
  ): Promise<void> {
    // Only wait for this pane's worker. A different pane can be saved in parallel.
    if (this.pending) await this.pending.saved;
    if (!current()) return;
    if (clear) {
      if (viewer.getLoadEpoch() !== this.previousRequest) return;
      this.allowEditing(viewer);
      viewer.clearDocument();
      resetView(viewer, defaultTheme);
    }
    let binding: Pick<Binding, "source" | "mirrored" | "modified"> | null = null;
    try {
      const captured = sources.get(tab.id);
      const restored = await restorePaneDocument(
        viewer,
        getPrimary?.() ?? null,
        tab,
        activeId,
        sources,
        current,
        (source, mirrored, modified) => {
          this.automaticRequest = viewer.getLoadEpoch() + 1;
          binding = { source, mirrored, modified };
        },
        (problem) => {
          if (!current()) return;
          if (problem === "restore-annotations") {
            this.blocked.add(viewer);
            viewer.inert = true;
          }
          this.report?.(tab.id, problem);
        },
      );
      if (current() && restored && binding && viewer.getLoadEpoch() === this.automaticRequest) {
        this.bindRestored(
          viewer,
          tab.id,
          binding,
          captured === sources.get(tab.id) ? captured : undefined,
        );
      }
    } catch {
      // A rejected viewer load must never make the previous document capturable.
    }
  }
}
