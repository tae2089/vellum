import type { VellumViewerElement } from "../vellum-viewer.js";
import type { WorkspacePane } from "./workspace-pane.js";
import type { WorkspaceState, WorkspaceTab } from "./workspace-state.js";
import type { WorkspaceTabSnapshot } from "./workspace-tab-snapshot.js";

type Sources = Map<string, WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>>;

/** Reconcile the two live copies only when a pane leaves a tab or joins its peer. */
export class WorkspaceEdits {
  constructor(
    private readonly ws: WorkspaceState,
    private readonly primary: WorkspacePane,
    private readonly secondary: WorkspacePane,
    private readonly sources: Sources,
    private readonly fork: (tab: WorkspaceTab, snapshot: WorkspaceTabSnapshot) => void,
  ) {}

  leavePrimary(viewer: VellumViewerElement | null): void {
    const id = this.ws.activeTabId;
    if (this.primary.edited(id)) this.secondary.primaryMovedOn(id);
    this.primary.capture(viewer, this.ws.getTab(id), this.sources);
  }

  mirrorPrimary(viewer: VellumViewerElement | null, id: string): VellumViewerElement | null {
    if (!viewer || !this.primary.owns(viewer, id)) return null;
    this.primary.checkpoint(id);
    return viewer;
  }

  /**
   * A file opened over the tab shown in both panes has nowhere to go when the split
   * ends, because that tab belongs to the primary. Give it a tab of its own (#2582).
   */
  loadSecondary(viewer: VellumViewerElement): boolean {
    const id = this.ws.secondaryTabId;
    const previous = this.secondary.source;
    if (!this.secondary.onLoad(viewer, id)) return false;
    const source = viewer.getLastLoadedSource();
    // Reloading the pane's own document is not a replacement.
    if (id !== this.ws.activeTabId || source === previous) return false;
    const tab = this.ws.addCopy();
    this.ws.updateFileTitle(source, tab.id);
    this.ws.selectSecondaryTab(tab.id);
    this.secondary.moveTo(tab.id);
    return true;
  }

  /** Save an edited secondary before the primary reads its tab's snapshot. */
  joinSecondary(viewer: VellumViewerElement | null, id: string): Promise<boolean> | null {
    if (!this.ws.splitMode || this.ws.secondaryTabId !== id || !this.secondary.shouldShare(id))
      return null;
    if (!this.secondary.capture(viewer, this.ws.getTab(id), this.sources)) return null;
    const saved = this.secondary.saving;
    if (saved) this.secondary.checkpoint(id, saved);
    return saved;
  }

  leaveSecondary(viewer: VellumViewerElement | null): Promise<string | null> | null {
    const id = this.ws.secondaryTabId;
    const tab = this.ws.getTab(id);
    if (!this.ws.splitMode || !tab) return null;
    const conflict = this.secondary.hasNewerPrimary(id) || this.primary.edited(id);
    // Keep an independent copy out of the original tab even while the worker saves it.
    const storage = conflict ? new Map<string, Promise<WorkspaceTabSnapshot>>() : this.sources;
    const previous = this.sources.get(id);
    if (!this.secondary.capture(viewer, tab, storage, this.ws.activeTabId)) return null;
    const capture = storage.get(id);
    const pending = this.secondary.saving;
    const primary = this.ws.activeTabId;
    return (async () => {
      if (!(await pending) || !capture || !this.ws.getTab(id)) return null;
      const snapshot = await capture;
      if (this.ws.getTab(id) !== tab) return null;
      if (conflict || this.primary.edited(id) || this.sources.get(id) !== capture) {
        if (this.sources.get(id) === capture) {
          if (previous) this.sources.set(id, previous);
          else this.sources.delete(id);
        }
        this.fork(tab, snapshot);
        return null;
      }
      return primary === id ? id : null;
    })();
  }
}
