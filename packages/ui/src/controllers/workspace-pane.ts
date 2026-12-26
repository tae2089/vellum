import type { DocumentSource } from "@vellum/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { WorkspaceTab } from "./workspace-state.js";
import {
  captureTabSnapshot,
  restorePaneDocument,
  type WorkspaceProblem,
  type WorkspaceTabSnapshot,
} from "./workspace-tab-snapshot.js";

type Sources = Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>;
type Binding = {
  viewer: VellumViewerElement;
  tabId: string;
  source: DocumentSource;
  mirrored: boolean;
};

/** Selection changes immediately. Ownership follows once the document and annotations are ready. */
export class WorkspacePane {
  private owner: Binding | null = null;
  private pending: Promise<boolean> | null = null;
  private readonly blocked = new WeakSet<VellumViewerElement>();

  get saving(): Promise<boolean> | null {
    return this.pending;
  }

  private allowEditing(viewer: VellumViewerElement): void {
    if (this.blocked.delete(viewer)) viewer.inert = false;
  }
  private generation = 0;
  private previousRequest = -1;
  private automaticRequest = -1;

  constructor(
    private target = "",
    private readonly report?: (tabId: string, problem: WorkspaceProblem) => void,
    private readonly stay?: (tabId: string) => boolean,
  ) {}

  select(tabId: string, viewer: VellumViewerElement | null): () => boolean {
    this.target = tabId;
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
    this.owner = { viewer, tabId, source, mirrored: false };
    return true;
  }

  owns(viewer: VellumViewerElement, tabId: string): boolean {
    const owner = this.owner;
    if (!owner || owner.tabId !== tabId || owner.viewer !== viewer) return false;
    const state = viewer.getEngine().getState();
    return state.loaded && !state.loading && owner.source === viewer.getLastLoadedSource();
  }

  capture(
    viewer: VellumViewerElement | null,
    tab: WorkspaceTab | undefined,
    sources: Sources,
    activeId?: string,
  ): boolean {
    if (!viewer || !tab || !this.owns(viewer, tab.id)) return false;
    // An untouched secondary copy must never replace newer edits in the primary pane.
    if ((this.owner?.mirrored || activeId === tab.id) && !viewer.hasEdits()) return false;
    const owner = this.owner;
    const request = viewer.getLoadEpoch();
    const snap = captureTabSnapshot(viewer, viewer.getLastLoadedSource(), tab.title, (problem) => {
      if (sources.get(tab.id) === snap) this.report?.(tab.id, problem);
    });
    sources.set(tab.id, snap);
    const pending = snap.then((saved) => {
      if (this.pending === pending) this.pending = null;
      if (!saved.incomplete) return true;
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
    this.pending = pending;
    return true;
  }

  async restore(
    viewer: VellumViewerElement,
    getPrimary: (() => VellumViewerElement | null) | null,
    tab: WorkspaceTab,
    activeId: string,
    sources: Sources,
    current: () => boolean,
    clear: boolean,
  ): Promise<void> {
    // Only wait for this pane's worker. A different pane can be saved in parallel.
    if (this.pending) await this.pending;
    if (!current()) return;
    if (clear) {
      if (viewer.getLoadEpoch() !== this.previousRequest) return;
      this.allowEditing(viewer);
      viewer.clearDocument();
    }
    let binding: Binding | null = null;
    try {
      const restored = await restorePaneDocument(
        viewer,
        getPrimary?.() ?? null,
        tab,
        activeId,
        sources,
        current,
        (source, mirrored) => {
          this.automaticRequest = viewer.getLoadEpoch() + 1;
          binding = { viewer, tabId: tab.id, source, mirrored };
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
      if (current() && restored && viewer.getLoadEpoch() === this.automaticRequest) {
        this.owner = binding;
      }
    } catch {
      // A rejected viewer load must never make the previous document capturable.
    }
  }
}
