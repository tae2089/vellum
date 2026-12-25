import type { VellumLocale } from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { WorkspaceState, type WorkspaceTab } from "../controllers/workspace-state.js";
import {
  captureTabSnapshot,
  restoreTabAnnotations,
  restoreTabViewport,
  type WorkspaceTabSnapshot,
} from "../controllers/workspace-tab-snapshot.js";
import type { VellumViewerElement, ViewerTheme } from "../vellum-viewer.js";

export { WorkspaceState, type WorkspaceTab };

@customElement("vellum-workspace")
export class VellumWorkspaceElement extends LitElement {
  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-height: 480px;
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--vellum-workspace-bg, #f1f5f9);
      color: var(--vellum-workspace-fg, #0f172a);
    }
    :host([theme="dark"]) {
      --vellum-workspace-bg: #0f172a;
      --vellum-workspace-fg: #f1f5f9;
      --vellum-tab-bg: #1e293b;
      --vellum-tab-active-bg: #0f172a;
      --vellum-tab-border: #334155;
    }
    .tab-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 6px 8px;
      background: var(--vellum-tab-bg, #e2e8f0);
      border-bottom: 1px solid var(--vellum-tab-border, #cbd5e1);
      overflow-x: auto;
      flex-shrink: 0;
    }
    .tabs {
      display: flex;
      align-items: center;
      gap: 4px;
      flex: 1;
      min-width: 0;
    }
    .tab {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 5px 10px;
      border-radius: 6px 6px 0 0;
      border: 1px solid transparent;
      background: transparent;
      color: inherit;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .tab.active {
      background: var(--vellum-tab-active-bg, #ffffff);
      border-color: var(--vellum-tab-border, #cbd5e1);
      font-weight: 600;
    }
    .tab-close {
      border: none;
      background: transparent;
      color: inherit;
      opacity: 0.65;
      cursor: pointer;
      padding: 0 2px;
      font-size: 13px;
      line-height: 1;
    }
    .tab-close:hover {
      opacity: 1;
    }
    .ws-btn {
      padding: 5px 10px;
      border: 1px solid var(--vellum-tab-border, #cbd5e1);
      border-radius: 6px;
      background: var(--vellum-tab-active-bg, #ffffff);
      color: inherit;
      font-size: 12px;
      cursor: pointer;
      white-space: nowrap;
    }
    .ws-btn.active {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
    .panes {
      flex: 1;
      display: grid;
      grid-template-columns: 1fr;
      gap: 4px;
      min-height: 0;
    }
    .panes.split {
      grid-template-columns: 1fr 1fr;
    }
    .pane {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      border: 1px solid var(--vellum-tab-border, #cbd5e1);
      background: var(--vellum-tab-active-bg, #ffffff);
    }
    .pane-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 8px;
      font-size: 11px;
      border-bottom: 1px solid var(--vellum-tab-border, #cbd5e1);
      background: var(--vellum-tab-bg, #e2e8f0);
    }
    .pane vellum-viewer {
      flex: 1;
      min-height: 0;
      display: block;
    }
    select {
      font-size: 11px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--vellum-tab-border, #cbd5e1);
      background: var(--vellum-tab-active-bg, #ffffff);
      color: inherit;
    }
  `;

  @property({ type: String, reflect: true }) theme: ViewerTheme = "light";
  @property({ type: String }) locale: VellumLocale = "en";
  @property({ type: String, attribute: "assets-path" }) assetsPath = "/vellum-assets";
  @property({ type: Boolean, attribute: "split-mode", reflect: true }) splitMode = false;

  @state() private readonly ws = new WorkspaceState();
  @state() private version = 0;
  private readonly tabSources = new Map<
    string,
    WorkspaceTabSnapshot | Promise<WorkspaceTabSnapshot>
  >();
  private pendingCapture: Promise<unknown> | null = null;
  private primaryBoundSrc = "";
  private loadedTabId: string | null = null;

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
      return;
    }
    const loadOpts = saved.password !== undefined ? { password: saved.password } : undefined;
    await viewer.loadDocument(saved.source, loadOpts);
    if (this.ws.activeTabId !== nextTabId) return;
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
    this.loadedTabId = "";
    if (this.tabSources.has(nextTabId)) {
      await this.restoreSnapshotIntoViewer(viewer, nextTabId, this.tabSources.get(nextTabId));
      return;
    }
    if (!tab.src) {
      viewer.clearDocument?.();
      return;
    }
    this.primaryBoundSrc = tab.src;
    await viewer.loadDocument(tab.src);
    if (this.ws.activeTabId === nextTabId) this.loadedTabId = nextTabId;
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
    this.loadedTabId = "";
    const tab = this.ws.addTab(title, src);
    this.bump();
    if (!tab.src || this.tabSources.has(tab.id) || this.pendingCapture) {
      this.syncPrimaryAfterTabSwitch(tab.id);
    }
    return tab;
  }

  selectTab(id: string): boolean {
    const prevId = this.ws.activeTabId;
    if (prevId !== id) {
      this.capturePrimarySource(prevId);
      this.loadedTabId = "";
    }
    const changed = this.ws.selectTab(id);
    if (changed) {
      this.bump();
      if (prevId !== id) this.syncPrimaryAfterTabSwitch(id);
    }
    return changed;
  }

  selectSecondaryTab(id: string): boolean {
    const changed = this.ws.selectSecondaryTab(id);
    if (changed) this.bump();
    return changed;
  }

  closeTab(id: string): boolean {
    const wasActive = this.ws.activeTabId === id;
    const changed = this.ws.closeTab(id);
    if (changed) {
      this.tabSources.delete(id);
      this.bump();
      if (wasActive) this.syncPrimaryAfterTabSwitch(this.ws.activeTabId);
    }
    return changed;
  }

  toggleSplitView(): boolean {
    const next = this.ws.toggleSplitView();
    this.bump();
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
    const nextPrimarySrc = this.pendingCapture
      ? this.primaryBoundSrc
      : primaryTab && this.tabSources.has(primaryTab.id)
        ? ""
        : (primaryTab?.src ?? "");
    this.primaryBoundSrc = nextPrimarySrc;

    return html`
      <div class="tab-bar" role="tablist" aria-label="Workspace Tabs">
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
                <span>${tab.title}</span>
                ${
                  this.ws.tabs.length > 1
                    ? html`
                        <button
                          type="button"
                          class="tab-close"
                          aria-label="Close ${tab.title}"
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
          + Tab
        </button>
        <button
          type="button"
          class="ws-btn ${isSplit ? "active" : ""}"
          data-action="toggle-split"
          aria-pressed=${isSplit}
          @click=${() => this.toggleSplitView()}
        >
          Split View
        </button>
      </div>

      <div class="panes ${isSplit ? "split" : ""}">
        <div class="pane" data-pane-wrap="primary">
          ${
            isSplit
              ? html`<div class="pane-header"><span>Primary: ${primaryTab?.title ?? ""}</span></div>`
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
                    <span>Secondary</span>
                    <select
                      aria-label="Secondary pane tab"
                      .value=${secondaryTab?.id ?? ""}
                      @change=${(e: Event) => {
                        const target = e.target as HTMLSelectElement;
                        this.selectSecondaryTab(target.value);
                      }}
                    >
                      ${this.ws.tabs.map(
                        (tab) =>
                          html`<option value=${tab.id} ?selected=${tab.id === secondaryTab?.id}>${tab.title}</option>`,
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
