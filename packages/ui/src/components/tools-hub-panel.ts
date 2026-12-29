import {
  enMessages,
  type MeasurementItem,
  type PageTextDiffResult,
  type PdfAttachmentRow,
  type PdfEncryptionOptions,
  type PdfLayer,
  type VellumUiMessages,
} from "@vellum/core";
import { css, html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { ToolsDrawer } from "../controllers/tools-drawer.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { mailAttachmentsOf } from "./attachment-panel.js";
import { type ViewerModuleOptions, viewerModule } from "./viewer-module.js";

export type ToolsHubTab = "layers" | "attachments" | "measurements" | "diff" | "security";

export const DEFAULT_ENABLED_TOOLS: readonly ToolsHubTab[] = [
  "layers",
  "attachments",
  "measurements",
  "diff",
  "security",
];

export function resolveToolsHubLabel(tab: ToolsHubTab, messages: VellumUiMessages): string {
  switch (tab) {
    case "layers":
      return messages.toolLayers;
    case "attachments":
      return messages.toolAttachments;
    case "measurements":
      return messages.toolMeasurements;
    case "diff":
      return messages.toolDiff;
    case "security":
      return messages.toolSecurity;
  }
}

export class VellumToolsHubElement extends LitElement {
  constructor() {
    super();
    new ToolsDrawer(this);
  }
  static properties = {
    trustedTypesPolicy: { attribute: false },
    onModuleError: { attribute: false },
    open: { type: Boolean, reflect: true },
    activeTab: { type: String },
    enabledTools: { attribute: false },
    messages: { attribute: false },
    layers: { attribute: false },
    layerLimitExceeded: { attribute: false },
    layersReadOnly: { type: Boolean },
    attachments: { attribute: false },
    measurements: { attribute: false },
    diffResult: { attribute: false },
    measurementsConnected: { type: Boolean },
    diffConnected: { type: Boolean },
    signerConfigured: { type: Boolean },
    encryptionAvailable: { attribute: false },
    encryptStatus: { type: String },
    encryptError: { type: String },
    onEncryptionRequest: { attribute: false },
    encryptionOpen: { state: true },
    openedFromSecurityTab: { state: true },
  };

  static styles = css`
    :host {
      display: inline-block;
      position: relative;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .hub-trigger {
      height: var(--vellum-control-md, 36px);
      padding: 0 var(--vellum-space-3, 12px);
      border-radius: var(--vellum-radius-md, 8px);
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f8fafc);
      color: var(--vellum-tool-text, #0f172a);
      font-size: var(--vellum-text-md, 13px);
      font-weight: 600;
      cursor: pointer;
    }
    .hub-trigger[aria-expanded="true"] {
      background: var(--vellum-tool-info-bg, var(--vellum-accent-soft, #dcefe7));
      border-color: var(--vellum-accent, #0e6b52);
      color: var(--vellum-tool-accent, var(--vellum-accent, #0e6b52));
    }
    .hub-drawer {
      position: fixed;
      box-sizing:border-box;
      top: 52px;
      right: 12px;
      width: min(400px, calc(100vw - 24px));
      max-height: calc(100vh - 68px);
      overflow-y: auto;
      z-index: 50;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 10px;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
      padding: 12px;
    }
    .hub-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
    }
    .hub-header strong {
      font-size: 13px;
    }
    .hub-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 12px;
      border-bottom: 1px solid var(--vellum-tool-divider, #e2e8f0);
      padding-bottom: 8px;
    }
    .hub-tab {
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f8fafc);
      color: var(--vellum-tool-muted, #334155);
      font-size: 12px;
      cursor: pointer;
    }
    .hub-tab[aria-selected="true"] {
      background: var(--vellum-accent, #0e6b52);
      border-color: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
    }
    .hub-security {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .hub-close {
      padding: 3px 8px;
      border-radius: 6px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f8fafc);
      font-size: 12px;
      cursor: pointer;
    }
    .hub-unavailable {
      margin-bottom: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--vellum-tool-warn-border, #fde68a);
      background: var(--vellum-tool-warn-bg, #fffbeb);
      color: var(--vellum-tool-warn-text, #92400e);
      font-size: 12px;
    }
    .hub-status {
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 12px;
    }
    .hub-status.ok {
      border: 1px solid var(--vellum-tool-ok-border, #bbf7d0);
      background: var(--vellum-tool-ok-bg, #f0fdf4);
      color: var(--vellum-tool-ok-text, #166534);
    }
    .hub-status.err {
      border: 1px solid var(--vellum-tool-err-border, #fecaca);
      background: var(--vellum-tool-err-bg, #fef2f2);
      color: var(--vellum-tool-err-text, #991b1b);
    }
  `;

  trustedTypesPolicy?: ViewerModuleOptions["trustedTypesPolicy"];
  onModuleError?: ViewerModuleOptions["onModuleError"];
  open = false;
  activeTab: ToolsHubTab = "layers";
  enabledTools: readonly ToolsHubTab[] = DEFAULT_ENABLED_TOOLS;
  messages: VellumUiMessages = enMessages.ui;
  layers: PdfLayer[] = [];
  layerLimitExceeded = false;
  layersReadOnly = false;
  attachments: PdfAttachmentRow[] = [];
  measurements: MeasurementItem[] = [];
  diffResult: PageTextDiffResult | null = null;
  measurementsConnected = false;
  diffConnected = false;
  signerConfigured = false;
  encryptionAvailable = true;
  encryptStatus = "";
  encryptError = "";
  onEncryptionRequest?: (event: CustomEvent<PdfEncryptionOptions>) => void;
  private encryptionOpen = true;
  private openedFromSecurityTab = false;

  protected override firstUpdated(): void {
    // When mounted already open, the toggle did not exist during the first render.
    if (this.open) this.requestUpdate();
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("open")) {
      this.openedFromSecurityTab = false;
      this.encryptionOpen = true;
    } else if (changed.has("activeTab")) {
      this.openedFromSecurityTab = this.activeTab === "security";
      this.encryptionOpen = true;
    }
  }

  private get encryptionTrigger(): HTMLButtonElement | null {
    const selector = this.openedFromSecurityTab
      ? '[data-tool-tab="security"]'
      : '[data-action="toggle-tools-hub"]';
    return this.shadowRoot?.querySelector<HTMLButtonElement>(selector) ?? null;
  }

  private cancelEncryption(): void {
    if (this.openedFromSecurityTab) this.encryptionOpen = false;
    else this.close();
  }

  getVisibleTabs(): ToolsHubTab[] {
    const allowed = this.enabledTools.length > 0 ? this.enabledTools : DEFAULT_ENABLED_TOOLS;
    return DEFAULT_ENABLED_TOOLS.filter((tab) => allowed.includes(tab));
  }

  selectTab(tab: ToolsHubTab): void {
    // Re-selecting the active tab should reopen a canceled form without remounting the signer.
    if (tab === "security") {
      this.openedFromSecurityTab = true;
      this.encryptionOpen = true;
    }
    this.activeTab = tab;
    this.dispatchEvent(
      new CustomEvent<ToolsHubTab>("vellum-tools-tab-change", {
        detail: tab,
        bubbles: true,
        composed: true,
      }),
    );
  }

  toggleOpen(): void {
    this.open = !this.open;
    if (!this.open) {
      this.dispatchEvent(new CustomEvent("vellum-tools-close", { bubbles: true, composed: true }));
    }
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new CustomEvent("vellum-tools-close", { bubbles: true, composed: true }));
  }

  private readonly getDownloadToken = (items: PdfAttachmentRow[]): string | null => {
    if (!this.open || this.attachments !== items || !this.isConnected) return null;
    const tabs = this.getVisibleTabs();
    if ((tabs.includes(this.activeTab) ? this.activeTab : tabs[0]) !== "attachments") return null;
    // Check the viewer directly as its load epoch can advance before Lit propagates a new list.
    const viewer = (this.getRootNode() as ShadowRoot).host as VellumViewerElement | undefined;
    if (viewer?.localName !== "vellum-viewer") return "tools-hub";
    if (viewer.pdfAttachments !== items || viewer.getEngine().getState().loading) return null;
    return String(viewer.getLoadEpoch());
  };

  private removedSecurity() {
    const v = (this.getRootNode() as ShadowRoot)?.host as VellumViewerElement | undefined;
    return v?.getEngine?.()?.getRemovedRedactionSecurity?.() ?? null;
  }

  private renderEncryption() {
    if (!this.encryptionAvailable) {
      return html`<div class="hub-unavailable" role="status" data-unavailable-tool="encryption">${this.messages.encryptPdfOnly}</div>`;
    }
    return html`
      ${this.encryptStatus ? html`<div class="hub-status ok" role="status">${this.encryptStatus}</div>` : nothing}
      ${this.encryptError ? html`<div class="hub-status err" role="alert">${this.encryptError}</div>` : nothing}
      <vellum-encryption-dialog .messages=${this.messages} .open=${this.encryptionOpen} .returnFocus=${this.encryptionTrigger} .initialEncryption=${this.removedSecurity()} @vellum-encrypt-save=${this.onEncryptionRequest} @vellum-encrypt-cancel=${this.cancelEncryption}></vellum-encryption-dialog>
    `;
  }

  private renderActivePanel(tab: ToolsHubTab): TemplateResult {
    switch (tab) {
      case "layers":
        return html`<vellum-layer-panel
          .readOnly=${this.layersReadOnly}
          .layers=${this.layers}
          .limitExceeded=${this.layerLimitExceeded}
          .messages=${this.messages}
        ></vellum-layer-panel>`;
      case "attachments":
        return html`<vellum-attachment-panel
          .attachments=${this.attachments} .mail=${mailAttachmentsOf(this)}
          .messages=${this.messages}
          .getDownloadToken=${this.getDownloadToken}
        ></vellum-attachment-panel>`;
      case "measurements":
        return html`
          ${
            !this.measurementsConnected && this.measurements.length === 0
              ? html`<div class="hub-unavailable" role="status" data-unavailable-tool="measurements">${this.messages.measurementNotConfigured}</div>`
              : nothing
          }
          <vellum-measurement-layer .measurements=${this.measurements}></vellum-measurement-layer>
        `;
      case "diff":
        return html`
          ${
            !this.diffConnected && !this.diffResult
              ? html`<div class="hub-unavailable" role="status" data-unavailable-tool="diff">${this.messages.diffNotConfigured}</div>`
              : nothing
          }
          <vellum-diff-viewer .textDiff=${this.diffResult} .messages=${this.messages}></vellum-diff-viewer>
        `;
      case "security":
        return html`
          <div class="hub-security">
            ${this.renderEncryption()}
            ${
              !this.signerConfigured
                ? html`<div class="hub-unavailable" role="status" data-unavailable-tool="signer">${this.messages.signerNotConfigured}</div>`
                : nothing
            }
            <vellum-signer-workflow-panel .messages=${this.messages}></vellum-signer-workflow-panel>
          </div>
        `;
    }
  }

  protected render(): TemplateResult {
    const tabs = this.getVisibleTabs();
    const resolvedTab = tabs.includes(this.activeTab) ? this.activeTab : (tabs[0] ?? "layers");

    return html`
      <button
        type="button"
        class="hub-trigger"
        data-action="toggle-tools-hub"
        aria-expanded=${this.open ? "true" : "false"}
        @click=${this.toggleOpen}
      >
        ${this.messages.toolsHub}
      </button>
      ${
        this.open
          ? html`
              <section
                class="hub-drawer"
                role="region"
                aria-label=${this.messages.toolsHub}
                data-active-tool=${resolvedTab}
              >
                <div class="hub-header">
                  <strong>${this.messages.toolsHub}</strong>
                  <button
                    type="button"
                    class="hub-close"
                    data-action="close-tools-hub"
                    @click=${this.close}
                  >
                    ${this.messages.close}
                  </button>
                </div>
                <div class="hub-tabs" role="tablist" aria-label=${this.messages.toolsHub}>
                  ${tabs.map(
                    (tab) => html`
                      <button
                        type="button"
                        role="tab"
                        class="hub-tab"
                        data-tool-tab=${tab}
                        aria-selected=${tab === resolvedTab ? "true" : "false"}
                        @click=${() => this.selectTab(tab)}
                      >
                        ${resolveToolsHubLabel(tab, this.messages)}
                      </button>
                    `,
                  )}
                </div>
                <div role="tabpanel">
                  ${viewerModule(resolvedTab, this, this.renderActivePanel(resolvedTab), () => this.close())}
                </div>
              </section>
            `
          : nothing
      }
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-tools-hub")) {
  customElements.define("vellum-tools-hub", VellumToolsHubElement);
}
