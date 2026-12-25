import {
  enMessages,
  formatAttachmentSize,
  type PdfAttachment,
  sanitizeDisplayName,
  splitFileNameExtension,
  type VellumUiMessages,
} from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";

export function triggerAttachmentDownload(attachment: PdfAttachment): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined") return false;
  const blob = new Blob([attachment.data.slice()], {
    type: attachment.mimeType || "application/octet-stream",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = sanitizeDisplayName(attachment.fileName);
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

export function renderAttachmentList(
  attachments: PdfAttachment[],
  onDownload: (attachment: PdfAttachment) => void,
  messages: VellumUiMessages = enMessages.ui,
) {
  if (attachments.length === 0) {
    return html`<div class="empty">${messages.noAttachments}</div>`;
  }

  return html`
    <div class="att-list" role="list">
      ${attachments.map((att) => {
        const nameParts = splitFileNameExtension(att.fileName);
        return html`
          <div class="att-item" role="listitem" data-attachment-id=${att.id}>
            <div class="att-meta">
              <div class="att-name" title=${nameParts.fullName}>
                ${nameParts.baseName}${nameParts.extension ? html` <span class="att-ext" data-ext=${nameParts.extension}>${nameParts.extension}</span>` : nothing}
              </div>
              <div class="att-sub">
                ${formatAttachmentSize(att.size)} · ${att.mimeType}
              </div>
              ${att.description ? html`<div class="att-desc">${sanitizeDisplayName(att.description)}</div>` : nothing}
              ${att.skippedReason ? html`<div class="att-desc">${att.skippedReason}</div>` : nothing}
            </div>
            <button
              type="button"
              class="dl-btn"
              data-action="download"
              ?disabled=${Boolean(att.skippedReason)}
              aria-label="${messages.download} ${nameParts.fullName}"
              @click=${() => onDownload(att)}
            >
              ${messages.download}
            </button>
          </div>
        `;
      })}
    </div>
  `;
}

@customElement("vellum-attachment-panel")
export class VellumAttachmentPanelElement extends LitElement {
  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      font-family: system-ui, -apple-system, sans-serif;
      background: #ffffff;
      color: #0f172a;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 12px;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
      font-size: 13px;
      font-weight: 600;
    }
    .count {
      font-size: 11px;
      color: #475569;
      background: #e2e8f0;
      padding: 1px 6px;
      border-radius: 999px;
    }
    .content {
      flex: 1;
      overflow-y: auto;
    }
    .empty {
      padding: 16px;
      color: #64748b;
      font-size: 12px;
      text-align: center;
    }
    .att-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid #f1f5f9;
    }
    .att-meta {
      min-width: 0;
      flex: 1;
    }
    .att-name {
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .att-sub,
    .att-desc {
      font-size: 11px;
      color: #64748b;
    }
    .dl-btn {
      padding: 4px 8px;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      background: #ffffff;
      color: #0f172a;
      font-size: 11px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .dl-btn:hover {
      border-color: #2563eb;
      color: #2563eb;
    }
  `;

  @property({ type: Array }) attachments: PdfAttachment[] = [];
  @property({ attribute: false }) messages: VellumUiMessages = enMessages.ui;

  private handleDownload(attachment: PdfAttachment): void {
    const event = new CustomEvent("attachment-download", {
      detail: { attachment },
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    if (this.dispatchEvent(event)) {
      triggerAttachmentDownload(attachment);
    }
  }

  render() {
    return html`
      <div class="header">
        <span>${this.messages.attachmentsTitle}</span>
        <span class="count">${this.attachments.length}</span>
      </div>
      <div class="content">
        ${renderAttachmentList(this.attachments, (att) => this.handleDownload(att), this.messages)}
      </div>
    `;
  }
}
