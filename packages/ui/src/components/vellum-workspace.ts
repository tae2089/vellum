import { getMessages } from "@vellum/core";
import { html, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { closeFromButton } from "../controllers/workspace-close.js";
import { WorkspaceEdits } from "../controllers/workspace-edits.js";
import { fitLoadedPane, observeWorkspaceWidth } from "../controllers/workspace-layout.js";
import { WorkspacePane } from "../controllers/workspace-pane.js";
import { WorkspaceReset, type WorkspaceResetOptions } from "../controllers/workspace-reset.js";
import { WorkspaceState, type WorkspaceTab } from "../controllers/workspace-state.js";
import type {
  WorkspaceProblem,
  WorkspaceTabSnapshot,
} from "../controllers/workspace-tab-snapshot.js";
import { WorkspaceApi } from "../generated/workspace-api.js";
import { actionConfirmationStyles } from "../styles/action-confirmation-styles.js";
import { workspaceStyles } from "../styles/workspace-styles.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { ViewerOptionsElement } from "./viewer-options.js";
import {
  renderWorkspaceNotice,
  reportWorkspaceError,
  type WorkspaceNotice,
} from "./workspace-notices.js";
import { renderWorkspaceViewer } from "./workspace-viewer.js";

export { WorkspaceState, type WorkspaceTab };

declare global {
  interface HTMLElementTagNameMap {
    "vellum-workspace": VellumWorkspaceElement;
  }
}

@customElement("vellum-workspace")
export class VellumWorkspaceElement extends WorkspaceApi {
  static styles = [workspaceStyles, actionConfirmationStyles];
  private closeLifetime = new AbortController();

  @state() private readonly ws = new WorkspaceState();
  private readonly maskedSlots = new Map<string, number>();
  private nextMaskedSlot = 1;
  protected implGetDisplayTitle(tab: WorkspaceTab): string {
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
  @state() private notices: WorkspaceNotice[] = [];
  private readonly report = (tabId: string, reason: WorkspaceProblem) => {
    if (!this.ws.getTab(tabId)) return;
    if (!this.notices.some((item) => item.tabId === tabId && item.reason === reason)) {
      this.notices = [...this.notices, { tabId, reason }];
    }
    reportWorkspaceError(this, this.locale, reason);
  };
  private readonly primary = new WorkspacePane(this.ws.activeTabId, this.report, (tabId) => {
    if (!this.ws.selectTab(tabId)) return false;
    this.requestUpdate();
    return true;
  });
  private readonly secondary = new WorkspacePane("", this.report, (tabId) => {
    if (!this.ws.selectSecondaryTab(tabId)) return false;
    this.ws.setSplitMode(true);
    this.requestUpdate("splitMode", false);
    return true;
  });

  @state() private closingSplit = false;
  @state() private session = 0;
  private masks = { primary: false, secondary: false };
  private readonly reset = new WorkspaceReset(
    this.ws,
    { primary: this.primary, secondary: this.secondary },
    (name) => this.getViewerElement(name),
    this.tabSources,
  );
  private layoutObserver?: ResizeObserver;
  connectedCallback(): void {
    super.connectedCallback();
    this.layoutObserver = observeWorkspaceWidth(this);
    // Existing children will restore their documents in their own connectedCallback.
    // Flush pending host changes before those loads snapshot the viewer options.
    if (this.hasUpdated && this.isUpdatePending) this.performUpdate();
  }
  protected syncViewerOption(update: (viewer: ViewerOptionsElement) => void): void {
    // Links and downloads can be activated before the next workspace render.
    for (const viewer of this.renderRoot?.querySelectorAll("vellum-viewer") ?? []) update(viewer);
  }
  disconnectedCallback(): void {
    this.closeLifetime.abort();
    this.closeLifetime = new AbortController();
    this.primary.preserveOnDisconnect();
    this.secondary.preserveOnDisconnect();
    this.layoutObserver?.disconnect();
    super.disconnectedCallback();
  }
  protected implHasUnsavedChanges(): boolean {
    return this.reset.hasUnsavedChanges();
  }

  /** Start a fresh workspace. Unconfirmed edits block the reset. See #1189. */
  protected async implResetWorkspace(options: WorkspaceResetOptions = {}): Promise<boolean> {
    const cleared = await this.reset.run(options, () => {
      this.session++;
      this.masks = { primary: false, secondary: false };
      this.ws.reset();
      this.primary.reset(this.ws.activeTabId);
      this.secondary.reset("");
      this.tabSources.clear();
      this.maskedSlots.clear();
      this.nextMaskedSlot = 1;
      this.notices = [];
      this.closingSplit = false;
      this.getViewerElement("primary")?.clearDocument();
      this.getViewerElement("secondary")?.clearDocument();
      this.requestUpdate("splitMode", true);
    });
    if (cleared && this.isConnected) await this.updateComplete;
    return cleared;
  }
  private readonly edits = new WorkspaceEdits(
    this.ws,
    this.primary,
    this.secondary,
    this.tabSources,
    (tab, snapshot) => {
      const title = `${this.getDisplayTitle(tab)} (${getMessages(this.locale).ui.workspaceSecondaryEdits})`;
      const copy = this.ws.addCopy(title);
      this.tabSources.set(copy.id, snapshot);
      this.notices = [...this.notices, { tabId: copy.id, reason: "kept-copy" }];
      this.requestUpdate();
    },
  );
  private async afterSecondaryCapture(capture: Promise<string | null> | null): Promise<void> {
    const session = this.session;
    const shared = capture ? await capture : await this.secondary.saving?.then(() => null);
    if (session !== this.session) return;
    if (shared && this.ws.activeTabId === shared) this.syncPrimaryAfterTabSwitch(shared);
    this.closingSplit = false;
  }
  private syncPrimaryAfterTabSwitch(nextTabId: string, previous?: string): void {
    const joining = this.edits.joinSecondary(this.getViewerElement("secondary"), nextTabId);
    const current = this.primary.select(nextTabId, this.getViewerElement("primary"));
    void this.updateComplete.then(async () => {
      if (joining && !(await joining) && current() && previous && this.ws.selectTab(previous)) {
        this.requestUpdate();
        this.syncPrimaryAfterTabSwitch(previous);
        return;
      }
      const tab = this.ws.getTab(nextTabId);
      const viewer = this.getViewerElement("primary");
      if (!tab || !viewer || !current()) return;
      const sources = this.tabSources;
      await this.primary.restore(viewer, null, tab, nextTabId, sources, current, true, this.theme);
    });
  }
  protected implAddTab(title?: string, src = ""): WorkspaceTab {
    this.edits.leavePrimary(this.getViewerElement("primary"));
    const tab = this.ws.addTab(title, src);
    this.requestUpdate();
    this.syncPrimaryAfterTabSwitch(tab.id);
    return tab;
  }
  protected implSelectTab(id: string): boolean {
    const prevId = this.ws.activeTabId;
    if (!this.ws.getTab(id)) return false;
    if (prevId !== id) this.edits.leavePrimary(this.getViewerElement("primary"));
    const changed = this.ws.selectTab(id);
    if (changed) {
      this.requestUpdate();
      if (prevId !== id) this.syncPrimaryAfterTabSwitch(id, prevId);
    }
    return changed;
  }
  private syncSecondaryPane(clearPrevious = false): void {
    if (!this.ws.splitMode) return;
    const targetId = this.ws.secondaryTabId;
    const current = this.secondary.select(targetId, this.getViewerElement("secondary"));
    void this.updateComplete.then(async () => {
      const viewer = this.getViewerElement("secondary");
      const tab = this.ws.getTab(targetId);
      if (!viewer || !tab || !current()) return;
      const primary = this.getViewerElement("primary");
      await this.secondary.restore(
        viewer,
        () => this.edits.mirrorPrimary(primary, targetId),
        tab,
        this.ws.activeTabId,
        this.tabSources,
        current,
        clearPrevious,
      );
    });
  }
  protected implSelectSecondaryTab(id: string): boolean {
    if (!this.ws.getTab(id)) return false;
    const previous = this.ws.secondaryTabId;
    if (previous === id) return true;
    const captured = this.edits.leaveSecondary(this.getViewerElement("secondary"));
    this.ws.selectSecondaryTab(id);
    this.requestUpdate();
    this.syncSecondaryPane(true);
    if (captured) void this.afterSecondaryCapture(captured);
    return true;
  }
  private renderClose(tab: WorkspaceTab) {
    const ui = getMessages(this.locale).ui;
    return html`
                        <button
                          type="button"
                          class="tab-close"
                          aria-label="${ui.workspaceCloseTab} ${this.getDisplayTitle(tab)}"
                          @click=${(e: Event) => {
                            e.stopPropagation();
                            void closeFromButton(
                              this,
                              tab,
                              e.currentTarget as HTMLElement,
                              this.tabSources,
                              this.primary,
                              this.secondary,
                              this.closeLifetime.signal,
                            );
                          }}
                        >
                          ×
                        </button>
                      `;
  }
  protected implCloseTab(id: string): boolean {
    const wasActive = this.ws.activeTabId === id;
    const wasSecondary = this.ws.secondaryTabId === id;
    const changed = this.ws.closeTab(id);
    if (changed) {
      this.tabSources.delete(id);
      this.notices = this.notices.filter((item) => item.tabId !== id);
      this.requestUpdate();
      if (wasActive) this.syncPrimaryAfterTabSwitch(this.ws.activeTabId);
      if (wasSecondary && this.ws.splitMode) this.syncSecondaryPane(true);
    }
    return changed;
  }
  protected readSplitMode(): boolean {
    return this.ws.splitMode;
  }
  protected writeSplitMode(enabled: boolean) {
    if (enabled === this.ws.splitMode) return;
    const captured = enabled ? null : this.edits.leaveSecondary(this.getViewerElement("secondary"));
    if (!enabled) this.secondary.select("", null);
    this.ws.setSplitMode(enabled);
    this.requestUpdate();
    if (enabled) this.syncSecondaryPane();
    else if (captured || this.secondary.saving) {
      // Don't disconnect the worker before knowing whether the edits can be saved.
      this.closingSplit = true;
      void this.afterSecondaryCapture(captured);
    }
  }
  protected implToggleSplitView(): boolean {
    this.splitMode = !this.splitMode;
    return this.splitMode;
  }
  private onPrimaryLoad(event: Event): void {
    if (!this.primary.onLoad(event.currentTarget as VellumViewerElement, this.ws.activeTabId))
      return;
    const viewer = event.currentTarget as VellumViewerElement;
    if (this.ws.updateFileTitle(viewer.getLastLoadedSource())) this.requestUpdate();
    this.tabSources.delete(this.ws.activeTabId);
    this.secondary.primaryMovedOn(this.ws.activeTabId);
    if (!this.splitMode || this.ws.secondaryTabId !== this.ws.activeTabId) return;
    // The split can be mounted before the first File is selected.
    const state = this.getViewerElement("secondary")?.getEngine()?.getState();
    if (!state?.loaded && !state?.loading) this.syncSecondaryPane();
  }
  protected implGetTabs(): WorkspaceTab[] {
    return this.ws.tabs.map((t) => ({ ...t }));
  }
  protected implGetActiveTabId(): string {
    return this.ws.activeTabId;
  }
  protected implGetSecondaryTabId(): string {
    return this.ws.secondaryTabId;
  }
  protected implGetViewerElement(
    pane: "primary" | "secondary" = "primary",
  ): VellumViewerElement | null {
    return this.renderRoot?.querySelector(`vellum-viewer[data-pane="${pane}"]`) ?? null;
  }

  render() {
    const session = this.session;
    const primaryTab = this.ws.getTab(this.ws.activeTabId) ?? this.ws.tabs[0];
    const secondaryTab = this.ws.getTab(this.ws.secondaryTabId) ?? primaryTab;
    const primaryLoad = (event: Event) => {
      if (session !== this.session) return;
      this.onPrimaryLoad(event);
      fitLoadedPane(event.currentTarget as VellumViewerElement);
    };
    const secondaryLoad = (event: Event) => {
      if (session !== this.session || !secondaryTab) return;
      const pane = event.currentTarget as VellumViewerElement;
      if (this.edits.loadSecondary(pane)) this.requestUpdate();
      fitLoadedPane(pane);
    };
    const isSplit = this.splitMode || this.closingSplit;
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
                ${this.ws.tabs.length > 1 ? this.renderClose(tab) : nothing}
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

      ${this.notices.map((item) => {
        const tab = this.ws.getTab(item.tabId);
        return renderWorkspaceNotice(item, this.locale, tab && this.getDisplayTitle(tab), () => {
          this.notices = this.notices.filter((other) => other !== item);
        });
      })}
      ${repeat(
        [session],
        (id) => id,
        () => html`<div class="panes ${isSplit ? "split" : ""}">
        <div class="pane" data-pane-wrap="primary">
          ${
            isSplit
              ? html`<div class="pane-header"><span>${ui.workspacePrimary}: ${primaryTab ? this.getDisplayTitle(primaryTab) : ""}</span></div>`
              : nothing
          }
          ${renderWorkspaceViewer(this, "primary", primaryLoad, this.masks)}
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
                  ${renderWorkspaceViewer(this, "secondary", secondaryLoad, this.masks)}
                </div>
              `
            : nothing
        }
      </div>`,
      )}
    `;
  }
}
