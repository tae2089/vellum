import { getMessages, type VellumLocale } from "@vellum/core";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { WorkspaceState, type WorkspaceTab } from "../controllers/workspace-state.js";
import {
  captureTabSnapshot,
  restoreTabAnnotations,
  restoreTabViewport,
  syncSecondaryPaneViewer,
  type WorkspaceTabSnapshot,
} from "../controllers/workspace-tab-snapshot.js";
import { workspaceStyles } from "../styles/workspace-styles.js";
import type { VellumViewerElement, ViewerTheme } from "../vellum-viewer.js";

export { WorkspaceState, type WorkspaceTab };

@customElement("vellum-workspace")
export class VellumWorkspaceElement extends LitElement {
  static styles = workspaceStyles;

  @property({ type: String, reflect: true }) theme: ViewerTheme = "light";
  @property({ type: String }) locale: VellumLocale = "en";
  @property({ type: String, attribute: "assets-path" }) assetsPath = "/vellum-assets";
  @property({ type: Boolean, attribute: "split-mode", reflect: true }) splitMode = false;
  /** Masks document titles across tabs, close aria-labels, and split view headers (#936). */
  @property({ type: Boolean, attribute: "mask-titles" }) maskTitles = false;

  @state() private readonly ws = new WorkspaceState();
  @state() private version = 0;
  private readonly maskedSlots = new Map<string, number>();
  private nextMaskedSlot = 1;

  getDisplayTitle(tab: WorkspaceTab): string {
    const ui = getMessages(this.locale).ui;
    if (!this.maskTitles) {
      const autoMatch = /^Document (\d+)$/.exec(tab.title);
      return autoMatch ? `${ui.workspaceDefaultTab} ${autoMatch[1]}` : tab.title;
    }
    let slot = this.maskedSlots.get(tab.id);
    if (slot === undefined) {
      slot = this.nextMaskedSlot++;
      this.maskedSlots.set(tab.id, slot);
    }
    return `${ui.workspaceDefaultTab} ${slot}`;
  }
  private readonly tabSources = new Map<
    string,
    WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>
  >();
  private pendingCapture: Promise<unknown> | null = null;
  private primaryManagedByController = false;
  private loadedTabId: string | null = null;
  private loadedSecondaryTabId: string | null = null;

  private captureSecondarySource(tabId: string | null): void {
    if (!tabId || !this.ws.splitMode) return;
    const tab = this.ws.getTab(tabId);
    const viewer = this.getViewerElement("secondary");
    if (!tab || !viewer) return;
    const loaded = viewer.getEngine?.().getState().loaded ?? false;
    const last = viewer.getLastLoadedSource?.() ?? null;
    if (!loaded && !last) return;
    const snap = captureTabSnapshot(viewer, last, tab.title);
    this.tabSources.set(tabId, snap);
    const pending = snap.finally(() => {
      if (this.pendingCapture === pending) this.pendingCapture = null;
    });
    this.pendingCapture = pending;
  }

  private capturePrimarySource(tabId: string): void {
    const tab = this.ws.getTab(tabId);
    const viewer = this.getViewerElement("primary");
    if (!tab || !viewer) return;
    const loaded = viewer.getEngine?.().getState().loaded ?? false;
    const last = viewer.getLastLoadedSource?.() ?? null;
    if (!loaded && !last) return;
    // Only associate a snapshot with the tab whose document is actually loaded (#523).
    if (this.pendingCapture || (this.loadedTabId !== null && this.loadedTabId !== tabId)) return;
    const snap = captureTabSnapshot(viewer, last, tab.title);
    this.tabSources.set(tabId, snap);
    const pending = snap.finally(() => {
      if (this.pendingCapture === pending) this.pendingCapture = null;
    });
    this.pendingCapture = pending;
  }

  private async restoreSnapshotIntoViewer(
    viewer: VellumViewerElement,
    nextTabId: string,
    raw: WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot> | undefined,
  ): Promise<void> {
    const saved = raw instanceof Promise ? await raw : raw;
    if (this.ws.activeTabId !== nextTabId) return;
    if (!saved?.source) {
      viewer.clearDocument?.();
      this.loadedTabId = null;
      return;
    }
    viewer.clearDocument?.();
    const loadOpts = saved.password !== undefined ? { password: saved.password } : undefined;
    try {
      await viewer.loadDocument(saved.source, loadOpts);
    } catch {
      if (this.ws.activeTabId === nextTabId) this.loadedTabId = null;
      return;
    }
    if (this.ws.activeTabId !== nextTabId) return;
    const isLoaded = viewer.getEngine?.().getState().loaded ?? true;
    if (!isLoaded) {
      this.loadedTabId = null;
      return;
    }
    restoreTabViewport(viewer, saved);
    await restoreTabAnnotations(viewer, saved.annotations, () => this.ws.activeTabId === nextTabId);
    if (this.ws.activeTabId === nextTabId) this.loadedTabId = nextTabId;
  }

  private async restorePrimaryTab(nextTabId: string): Promise<void> {
    if (this.pendingCapture) await this.pendingCapture.catch(() => undefined);
    if (this.ws.activeTabId !== nextTabId) return;
    const tab = this.ws.getTab(nextTabId);
    const viewer = this.getViewerElement("primary");
    if (!tab || !viewer) return;
    this.loadedTabId = null;
    if (this.tabSources.has(nextTabId)) {
      await this.restoreSnapshotIntoViewer(viewer, nextTabId, this.tabSources.get(nextTabId));
      return;
    }
    viewer.clearDocument?.();
    if (!tab.src) return;
    try {
      await viewer.loadDocument(tab.src);
    } catch {
      if (this.ws.activeTabId === nextTabId) this.loadedTabId = null;
      return;
    }
    if (this.ws.activeTabId === nextTabId && (viewer.getEngine?.().getState().loaded ?? true)) {
      this.loadedTabId = nextTabId;
    }
  }

  private syncPrimaryAfterTabSwitch(nextTabId: string): void {
    void this.updateComplete.then(() => this.restorePrimaryTab(nextTabId));
  }

  private bump(): void {
    this.splitMode = this.ws.splitMode;
    this.version += 1;
    this.requestUpdate();
  }

  addTab(title?: string, src = ""): WorkspaceTab {
    const prevId = this.ws.activeTabId;
    this.capturePrimarySource(prevId);
    this.loadedTabId = null;
    this.primaryManagedByController = true;
    const tab = this.ws.addTab(title, src);
    this.bump();
    this.syncPrimaryAfterTabSwitch(tab.id);
    return tab;
  }

  selectTab(id: string): boolean {
    const prevId = this.ws.activeTabId;
    if (prevId !== id) {
      this.capturePrimarySource(prevId);
      this.loadedTabId = null;
      this.primaryManagedByController = true;
    }
    const changed = this.ws.selectTab(id);
    if (changed) {
      this.bump();
      if (prevId !== id) this.syncPrimaryAfterTabSwitch(id);
    }
    return changed;
  }

  private syncSecondaryPane(): void {
    if (!this.ws.splitMode) return;
    const targetId = this.ws.secondaryTabId;
    void this.updateComplete.then(async () => {
      if (this.pendingCapture) await this.pendingCapture.catch(() => undefined);
      if (!this.ws.splitMode || this.ws.secondaryTabId !== targetId) return;
      const secViewer = this.getViewerElement("secondary");
      const secTab = this.ws.getTab(targetId);
      await syncSecondaryPaneViewer(
        secViewer,
        this.getViewerElement("primary"),
        secTab,
        this.ws.activeTabId,
        this.tabSources,
      );
      if (this.ws.splitMode && this.ws.secondaryTabId === targetId) {
        this.loadedSecondaryTabId = secTab ? targetId : null;
      }
    });
  }

  selectSecondaryTab(id: string): boolean {
    const prevSecId = this.ws.secondaryTabId;
    if (prevSecId !== id) {
      this.captureSecondarySource(prevSecId);
    }
    const changed = this.ws.selectSecondaryTab(id);
    if (changed) {
      this.bump();
      this.syncSecondaryPane();
      if (prevSecId === this.ws.activeTabId && prevSecId !== id) {
        this.syncPrimaryAfterTabSwitch(this.ws.activeTabId);
      }
    }
    return changed;
  }

  closeTab(id: string): boolean {
    const wasActive = this.ws.activeTabId === id;
    const wasSecondary = this.ws.secondaryTabId === id;
    const changed = this.ws.closeTab(id);
    if (changed) {
      this.tabSources.delete(id);
      if (wasSecondary) this.loadedSecondaryTabId = null;
      this.bump();
      if (wasActive) this.syncPrimaryAfterTabSwitch(this.ws.activeTabId);
      if (wasSecondary && this.ws.splitMode) this.syncSecondaryPane();
    }
    return changed;
  }

  toggleSplitView(): boolean {
    if (this.ws.splitMode && this.loadedSecondaryTabId) {
      const secId = this.loadedSecondaryTabId;
      this.captureSecondarySource(secId);
      this.loadedSecondaryTabId = null;
      const next = this.ws.toggleSplitView();
      this.bump();
      if (secId === this.ws.activeTabId) this.syncPrimaryAfterTabSwitch(this.ws.activeTabId);
      return next;
    }
    const next = this.ws.toggleSplitView();
    this.bump();
    if (next) this.syncSecondaryPane();
    return next;
  }

  getTabs(): WorkspaceTab[] {
    return this.ws.tabs.map((t) => ({ ...t }));
  }

  getActiveTabId(): string {
    return this.ws.activeTabId;
  }

  getSecondaryTabId(): string {
    return this.ws.secondaryTabId;
  }

  getViewerElement(pane: "primary" | "secondary" = "primary"): VellumViewerElement | null {
    return this.renderRoot.querySelector(`vellum-viewer[data-pane="${pane}"]`);
  }

  render() {
    // Reference version so Lit tracks imperative state updates cleanly
    void this.version;
    const primaryTab = this.ws.getTab(this.ws.activeTabId) ?? this.ws.tabs[0];
    const secondaryTab = this.ws.getTab(this.ws.secondaryTabId) ?? primaryTab;
    const isSplit = this.splitMode || this.ws.splitMode;
    const nextPrimarySrc =
      this.primaryManagedByController || this.pendingCapture
        ? ""
        : primaryTab && this.tabSources.has(primaryTab.id)
          ? ""
          : (primaryTab?.src ?? "");

    const ui = getMessages(this.locale).ui;
    return html`
      <div class="tab-bar" role="tablist" aria-label=${ui.workspaceTabsLabel}>
        <div class="tabs">
          ${this.ws.tabs.map(
            (tab) => html`
              <div
                class="tab ${tab.id === this.ws.activeTabId ? "active" : ""}"
                role="tab"
                aria-selected=${tab.id === this.ws.activeTabId}
                data-tab-id=${tab.id}
                @click=${() => this.selectTab(tab.id)}
              >
                <span>${this.getDisplayTitle(tab)}</span>
                ${
                  this.ws.tabs.length > 1
                    ? html`
                        <button
                          type="button"
                          class="tab-close"
                          aria-label="${ui.workspaceCloseTab} ${this.getDisplayTitle(tab)}"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            this.closeTab(tab.id);
                          }}
                        >
                          ×
                        </button>
                      `
                    : nothing
                }
              </div>
            `,
          )}
        </div>
        <button type="button" class="ws-btn" data-action="add-tab" @click=${() => this.addTab()}>
          ${ui.workspaceAddTab}
        </button>
        <button
          type="button"
          class="ws-btn ${isSplit ? "active" : ""}"
          data-action="toggle-split"
          aria-pressed=${isSplit}
          @click=${() => this.toggleSplitView()}
        >
          ${ui.workspaceSplitView}
        </button>
      </div>

      <div class="panes ${isSplit ? "split" : ""}">
        <div class="pane" data-pane-wrap="primary">
          ${
            isSplit
              ? html`<div class="pane-header"><span>${ui.workspacePrimary}: ${primaryTab ? this.getDisplayTitle(primaryTab) : ""}</span></div>`
              : nothing
          }
          <vellum-viewer
            data-pane="primary"
            theme=${this.theme}
            locale=${this.locale}
            assets-path=${this.assetsPath}
            .src=${nextPrimarySrc}
          ></vellum-viewer>
        </div>

        ${
          isSplit
            ? html`
                <div class="pane" data-pane-wrap="secondary">
                  <div class="pane-header">
                    <span>${ui.workspaceSecondary}</span>
                    <select
                      aria-label=${ui.workspaceSecondaryTabLabel}
                      .value=${secondaryTab?.id ?? ""}
                      @change=${(e: Event) => {
                        const target = e.target as HTMLSelectElement;
                        this.selectSecondaryTab(target.value);
                      }}
                    >
                      ${this.ws.tabs.map(
                        (tab) =>
                          html`<option value=${tab.id} ?selected=${tab.id === secondaryTab?.id}>${this.getDisplayTitle(tab)}</option>`,
                      )}
                    </select>
                  </div>
                  <vellum-viewer
                    data-pane="secondary"
                    theme=${this.theme}
                    locale=${this.locale}
                    assets-path=${this.assetsPath}
                    .src=${secondaryTab?.src ?? ""}
                  ></vellum-viewer>
                </div>
              `
            : nothing
        }
      </div>
    `;
  }
}
