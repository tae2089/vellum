import {
  enMessages,
  type MeasurementItem,
  type PageTextDiffResult,
  type PdfAttachmentRow,
  type PdfEncryptionOptions,
  type PdfLayer,
  type VellumLocale,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { ToolsDrawer } from "../controllers/tools-drawer.js";
import { renderViewerHwpEditor } from "../controllers/viewer-hwp-editor.js";
import { toolsHubStyles } from "../styles/tools-hub-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import { mailAttachmentsOf } from "./attachment-panel.js";
import { type ViewerModuleOptions, viewerModule } from "./viewer-module.js";

export type ToolsHubTab =
  "layers" | "attachments" | "measurements" | "diff" | "security" | "hwp-edit";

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
    case "hwp-edit":
      return messages.toolHwpEdit;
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
    docked: { type: Boolean, reflect: true },
    activeTab: { type: String, reflect: true },
    enabledTools: { attribute: false },
    locale: { type: String },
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

  static styles = [toolsHubStyles, touchTargetStyles];

  trustedTypesPolicy?: ViewerModuleOptions["trustedTypesPolicy"];
  onModuleError?: ViewerModuleOptions["onModuleError"];
  open = false;
  /** Shown as a panel without its own button and tabs. The host opens a tool with openTool(). */
  docked = false;
  activeTab: ToolsHubTab = "layers";
  enabledTools: readonly ToolsHubTab[] = DEFAULT_ENABLED_TOOLS;
  locale: VellumLocale = "en";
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
    if (this.docked) return this.moreButton;
    const selector = this.openedFromSecurityTab
      ? '[data-tool-tab="security"]'
      : '[data-action="toggle-tools-hub"]';
    return this.shadowRoot?.querySelector<HTMLButtonElement>(selector) ?? null;
  }

  /** The button of the menu that opened this docked panel. */
  get moreButton(): HTMLButtonElement | null {
    const root = this.getRootNode() as Partial<ShadowRoot>;
    return root.querySelector?.<HTMLButtonElement>('[data-action="more"]') ?? null;
  }

  openTool(tab: ToolsHubTab): void {
    this.open = true;
    this.selectTab(tab);
  }

  private cancelEncryption(): void {
    if (this.openedFromSecurityTab && !this.docked) this.encryptionOpen = false;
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
          <vellum-measurement-layer .locale=${this.locale} .measurements=${this.measurements}></vellum-measurement-layer>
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
      case "hwp-edit":
        return renderViewerHwpEditor(this);
    }
  }

  protected render(): TemplateResult {
    const tabs = this.getVisibleTabs();
    const resolvedTab =
      this.docked && this.activeTab === "hwp-edit"
        ? "hwp-edit"
        : tabs.includes(this.activeTab)
          ? this.activeTab
          : (tabs[0] ?? "layers");

    const title = this.docked
      ? resolveToolsHubLabel(resolvedTab, this.messages)
      : this.messages.toolsHub;
    return html`
      ${
        this.docked
          ? nothing
          : html`<button type="button" class="hub-trigger" data-action="toggle-tools-hub"
              aria-expanded=${this.open ? "true" : "false"} @click=${this.toggleOpen}>
              ${this.messages.toolsHub}
            </button>`
      }
      ${this.open ? this.renderDrawer(resolvedTab, title, tabs) : nothing}
    `;
  }

  private renderDrawer(active: ToolsHubTab, title: string, tabs: ToolsHubTab[]): TemplateResult {
    const panel = viewerModule(active, this, this.renderActivePanel(active), () => this.close());
    return html`
      <section class="hub-drawer" role="region" aria-label=${title} data-active-tool=${active}>
        <div class="hub-header">
          <strong>${title}</strong>
          <button type="button" class="hub-close" data-action="close-tools-hub" @click=${this.close}>
            ${this.messages.close}
          </button>
        </div>
        ${
          this.docked
            ? html`<div class="hub-content">${panel}</div>`
            : html`
                <div class="hub-tabs" role="tablist" aria-label=${this.messages.toolsHub}>
                  ${tabs.map(
                    (
                      tab,
                    ) => html`<button type="button" role="tab" class="hub-tab" data-tool-tab=${tab}
                      aria-selected=${tab === active ? "true" : "false"} @click=${() => this.selectTab(tab)}>
                      ${resolveToolsHubLabel(tab, this.messages)}
                    </button>`,
                  )}
                </div>
                <div role="tabpanel">${panel}</div>
              `
        }
      </section>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-tools-hub")) {
  customElements.define("vellum-tools-hub", VellumToolsHubElement);
}
