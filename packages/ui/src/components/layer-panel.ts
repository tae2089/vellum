import { enMessages, type PdfLayer, type VellumUiMessages } from "@vellum-sdk/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";

export function renderLayerList(
  layers: PdfLayer[],
  onToggle: (id: string) => void,
  messages: VellumUiMessages = enMessages.ui,
  readOnly = false,
) {
  if (layers.length === 0) {
    return html`<div class="empty">${messages.noLayers}</div>`;
  }

  const hasHiddenLayers = layers.some((layer) => !layer.visible);
  return html`
    ${
      hasHiddenLayers
        ? html`<p id="layer-notice" class="layer-notice" role="status">${messages.hiddenLayersNotice}</p>`
        : nothing
    }
    <div class="layer-list" role="list" aria-describedby=${hasHiddenLayers ? "layer-notice" : nothing}>
      ${layers.map(
        (layer) => html`
          <label class="layer-item" role="listitem" data-layer-id=${layer.id}>
            <input
              type="checkbox"
              ?disabled=${readOnly}
              .checked=${layer.visible}
              @change=${() => onToggle(layer.id)}
            />
            <span class="layer-name" title=${layer.name}>${layer.name}</span>
          </label>
        `,
      )}
    </div>
  `;
}

@customElement("vellum-layer-panel")
export class VellumLayerPanelElement extends LitElement {
  static styles = [
    css`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      font-family: system-ui, -apple-system, sans-serif;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 8px;
      overflow: hidden;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      background: var(--vellum-tool-raised, #f8fafc);
      border-bottom: 1px solid var(--vellum-tool-divider, #e2e8f0);
    }
    .title {
      font-size: 13px;
      font-weight: 600;
    }
    .actions {
      display: flex;
      gap: 6px;
    }
    button {
      padding: 3px 8px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 4px;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
      font-size: 11px;
      cursor: pointer;
    }
    button:hover {
      background: var(--vellum-tool-raised, #f1f5f9);
    }
    .content {
      flex: 1;
      overflow-y: auto;
      padding: 8px 0;
    }
    .layer-notice {
      margin: 2px 10px 8px;
      padding: 8px 10px;
      border-inline-start: 3px solid var(--vellum-accent, #0e6b52);
      border-radius: 4px;
      background: var(--vellum-tool-info-bg, var(--vellum-accent-soft, #dcefe7));
      color: var(--vellum-tool-accent, var(--vellum-accent, #0e6b52));
      font-size: 13px;
      line-height: 1.5;
      white-space: normal;
      word-break: keep-all;
      overflow-wrap: anywhere;
    }
    .empty {
      padding: 16px;
      color: var(--vellum-tool-muted, #64748b);
      font-size: 12px;
      text-align: center;
    }
    .layer-list {
      display: flex;
      flex-direction: column;
    }
    .layer-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 12px;
      font-size: 12px;
      cursor: pointer;
      user-select: none;
    }
    .layer-item:hover {
      background: var(--vellum-tool-raised, #f1f5f9);
    }
    .layer-name {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `,
    touchTargetStyles,
  ];

  @property({ type: Boolean }) readOnly = false;
  @property({ attribute: false }) limitExceeded = false;
  @property({ type: Array }) layers: PdfLayer[] = [];
  @property({ attribute: false }) messages: VellumUiMessages = enMessages.ui;

  private handleToggle(id: string): void {
    if (this.limitExceeded) return;
    this.layers = this.layers.map((layer) =>
      layer.id === id ? { ...layer, visible: !layer.visible } : layer,
    );
    const updated = this.layers.find((layer) => layer.id === id);
    this.dispatchEvent(
      new CustomEvent("layer-toggle", {
        detail: { id, visible: updated?.visible ?? true },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private handleShowAll(): void {
    if (this.limitExceeded) return;
    this.layers = this.layers.map((layer) => ({ ...layer, visible: true }));
    this.dispatchEvent(new CustomEvent("layer-show-all", { bubbles: true, composed: true }));
  }

  private handleHideAll(): void {
    if (this.limitExceeded) return;
    this.layers = this.layers.map((layer) => ({ ...layer, visible: false }));
    this.dispatchEvent(new CustomEvent("layer-hide-all", { bubbles: true, composed: true }));
  }

  render() {
    if (this.limitExceeded) {
      return html`<p class="layer-notice" role="status">${this.messages.layerCountLimit}</p>`;
    }
    return html`
      <div class="header">
        <span class="title">${this.messages.layersTitle}</span>
        ${
          this.layers.length > 0
            ? html`
                <div class="actions">
                  <button type="button" data-action="show-all" ?disabled=${this.readOnly} @click=${this.handleShowAll}>
                    ${this.messages.showAll}
                  </button>
                  <button type="button" data-action="hide-all" ?disabled=${this.readOnly} @click=${this.handleHideAll}>
                    ${this.messages.hideAll}
                  </button>
                </div>
              `
            : nothing
        }
      </div>
      <div class="content">
        ${renderLayerList(this.layers, (id) => this.handleToggle(id), this.messages, this.readOnly)}
      </div>
    `;
  }
}
