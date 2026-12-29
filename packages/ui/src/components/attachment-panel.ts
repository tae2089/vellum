import {
  enMessages,
  formatAttachmentSize,
  type PdfAttachment,
  type PdfAttachmentRow,
  sanitizeDisplayName,
  splitFileNameExtension,
  VellumError,
  type VellumUiMessages,
} from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { createAttachmentDownloadGuard } from "../controllers/attachment-download-guard.js";
import { actionConfirmationStyles } from "../styles/action-confirmation-styles.js";
import { requestActionConfirmation } from "./action-confirmation.js";

export function triggerAttachmentDownload(attachment: PdfAttachment): boolean {
  if (typeof document === "undefined" || typeof URL === "undefined") return false;
  const blob = new Blob([attachment.data.slice()], {
    type: attachment.mimeType || "application/octet-stream",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = splitFileNameExtension(attachment.fileName).fullName;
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
  return renderAttachmentRows(attachments, (attachment) => onDownload(attachment), messages);
}

function countExceeded(attachments: PdfAttachmentRow[]) {
  return (
    attachments.length === 1 &&
    attachments[0].id === "" &&
    attachments[0].skippedReason === "PDF_ATTACHMENT_LIMIT_EXCEEDED"
  );
}

function renderAttachmentRows<T extends PdfAttachmentRow>(
  attachments: T[],
  onDownload: (attachment: T, trigger: HTMLButtonElement) => void,
  messages: VellumUiMessages,
  failed?: { row: T; stopped: boolean },
  reading?: T,
) {
  if (countExceeded(attachments)) {
    return html`<div class="empty" role="status">${messages.attachmentCountLimit}</div>`;
  }
  if (attachments.length === 0) {
    return html`<div class="empty">${messages.noAttachments}</div>`;
  }

  return html`
    <div class="att-list" role="list">
      ${attachments.map((att) => {
        const { baseName, extension, fullName } = splitFileNameExtension(att.fileName);
        const badge = extension
          ? html`<span class="att-ext" data-ext=${extension}>${extension}</span>`
          : nothing;
        return html`
          <div class="att-item" role="listitem" data-attachment-id=${att.id}>
            <div class="att-meta">
              <div class="att-name" title=${fullName}>
                <span class="att-base">${baseName}</span>${badge}
              </div>
              <div class="att-sub">
                ${att.compressed ? messages.attachmentStoredSize : nothing}
                ${formatAttachmentSize(att.size)} · ${att.mimeType}
              </div>
              ${att.description ? html`<div class="att-desc">${sanitizeDisplayName(att.description)}</div>` : nothing}
              ${att.skippedReason ? html`<div class="att-desc">${att.skippedReason}</div>` : nothing}
              ${failed?.row === att ? html`<div class="att-desc" role="status">${failed.stopped ? messages.attachmentReaderStopped : messages.attachmentReadFailed}</div>` : nothing}
            </div>
            <button
              type="button"
              class="dl-btn"
              data-action="download"
              aria-busy=${reading === att ? "true" : "false"}
              ?disabled=${Boolean(att.skippedReason)}
              aria-label="${messages.download} ${fullName}"
              @click=${(event: Event) => onDownload(att, event.currentTarget as HTMLButtonElement)}
            >
              ${messages.download}
            </button>
          </div>
        `;
      })}
    </div>
  `;
}

function unchanged(row: PdfAttachmentRow) {
  const { id, fileName, mimeType } = row;
  const source = "data" in row ? row.data : row.read;
  return () =>
    !row.skippedReason &&
    row.id === id &&
    row.fileName === fileName &&
    row.mimeType === mimeType &&
    ("data" in row ? row.data : row.read) === source;
}

function downloadEvent(attachment: PdfAttachment) {
  return new CustomEvent("attachment-download", {
    detail: { attachment },
    bubbles: true,
    composed: true,
    cancelable: true,
  });
}

/** Attachments of an EML or MSG message; one without bytes is only listed. */
export interface MailAttachments {
  count: number;
  files: {
    fileName: string;
    mimeType: string;
    size: number;
    data?: Uint8Array;
    read?: () => Promise<Uint8Array | undefined>;
  }[];
}
const mailRowCache = new WeakMap<MailAttachments, PdfAttachmentRow[]>();
function mailRow(file: MailAttachments["files"][number], i: number): PdfAttachmentRow {
  const { data, read, ...named } = file;
  const row = { id: `mail-${i}`, ...named, description: "", compressed: false };
  if (data) return { ...row, data };
  if (read)
    return {
      ...row,
      read: async () => {
        const b = await read();
        if (!b) throw new VellumError("DOCUMENT_OPEN_FAILED", "Attachment unavailable.");
        return { ...row, data: b };
      },
    };
  return { ...row, data: new Uint8Array(), skippedReason: "ATTACHMENT_NOT_KEPT" };
}
function mailRows(mail: MailAttachments): PdfAttachmentRow[] {
  const made = mailRowCache.get(mail) ?? mail.files.map(mailRow);
  mailRowCache.set(mail, made);
  return made;
}
/** The message's list from the viewer that shows this Tools Hub. */
export function mailAttachmentsOf(hub: Element): MailAttachments | undefined {
  const viewer = (hub.getRootNode() as Partial<ShadowRoot>).host as
    | { getEngine?: () => { getState: () => { document?: object | null } } }
    | undefined;
  const document = viewer?.getEngine?.().getState().document;
  return (document as { mailAttachments?: MailAttachments } | null | undefined)?.mailAttachments;
}

@customElement("vellum-attachment-panel")
export class VellumAttachmentPanelElement extends LitElement {
  static styles = [
    actionConfirmationStyles,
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
      font-size: 13px;
      font-weight: 600;
    }
    .count {
      font-size: 11px;
      color: var(--vellum-tool-muted, #475569);
      background: var(--vellum-tool-chip, #e2e8f0);
      padding: 1px 6px;
      border-radius: 999px;
    }
    .content {
      flex: 1;
      overflow-y: auto;
    }
    .empty {
      padding: 16px;
      color: var(--vellum-tool-muted, #64748b);
      font-size: 12px;
      text-align: center;
    }
    .att-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--vellum-tool-divider, #f1f5f9);
    }
    .att-meta {
      min-width: 0;
      flex: 1;
    }
    .att-name {
      display: flex;
      font-size: 12px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
    }
    .att-base {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .att-ext {
      flex-shrink: 0;
    }
    .att-sub,
    .att-desc {
      font-size: 11px;
      color: var(--vellum-tool-muted, #64748b);
    }
    .dl-btn {
      padding: 4px 8px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 5px;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
      font-size: 11px;
      cursor: pointer;
      flex-shrink: 0;
    }
    .dl-btn:hover {
      border-color: var(--vellum-accent, #0e6b52);
      color: var(--vellum-tool-accent, var(--vellum-accent, #0e6b52));
    }
  `,
  ];

  @property({ type: Array }) attachments: PdfAttachmentRow[] = [];
  @property({ attribute: false }) messages: VellumUiMessages = enMessages.ui;
  @property({ attribute: false }) mail?: MailAttachments;
  /** @internal Only the Tools Hub opts into viewer-managed confirmation. */
  @property({ attribute: false }) getDownloadToken?: (items: PdfAttachmentRow[]) => string | null;
  @state() private failed?: { row: PdfAttachmentRow; stopped: boolean };
  @state() private reading?: PdfAttachmentRow;
  private pendingDownload?: { controller: AbortController; current: () => boolean };

  private cancelPending(): void {
    const pending = this.pendingDownload;
    this.pendingDownload = undefined;
    this.reading = undefined;
    pending?.controller.abort();
  }

  protected override willUpdate(): void {
    if (this.failed && !this.rows.includes(this.failed.row)) this.failed = undefined;
    if (this.pendingDownload && !this.pendingDownload.current()) this.cancelPending();
  }

  override disconnectedCallback(): void {
    this.cancelPending();
    super.disconnectedCallback();
  }

  private async readAttachment(
    row: Exclude<PdfAttachmentRow, PdfAttachment>,
    current: () => boolean,
  ): Promise<PdfAttachment | undefined> {
    this.reading = row;
    let stopped = false;
    try {
      const result = await row.read();
      if (!current()) return;
      if (
        result &&
        !result.skippedReason &&
        result.id === row.id &&
        result.fileName === row.fileName &&
        result.mimeType === row.mimeType
      )
        return result;
    } catch (error) {
      stopped = error instanceof VellumError && error.code === "PDF_METADATA_FAILED";
    }
    if (current()) this.failed = { row, stopped };
  }

  /** The listed rows: the PDF's own, or the files of the mail being read. */
  private get rows(): PdfAttachmentRow[] {
    return this.mail ? mailRows(this.mail) : this.attachments;
  }

  /** A mail's rows are confirmed before saving, like a PDF's (#3482). */
  private readonly mailToken = (items: PdfAttachmentRow[]) => (items === this.rows ? "mail" : null);

  private get confirmToken() {
    return this.mail ? this.mailToken : this.getDownloadToken;
  }

  private async handleDownload(row: PdfAttachmentRow, trigger: HTMLButtonElement): Promise<void> {
    if (this.pendingDownload || trigger.disabled || row.skippedReason) return;
    const getDownloadToken = this.confirmToken;
    const hubToken = this.getDownloadToken;
    const { rows: attachments, messages, shadowRoot } = this;
    this.failed = undefined;
    if (!getDownloadToken && "data" in row) {
      if (this.dispatchEvent(downloadEvent(row))) triggerAttachmentDownload(row);
      return;
    }
    if (!shadowRoot) return;
    const token = getDownloadToken ? getDownloadToken(attachments) : "standalone";
    if (token === null) return;
    const sameRow = unchanged(row);
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      this.isConnected &&
      shadowRoot.contains(trigger) &&
      !trigger.disabled &&
      this.getDownloadToken === hubToken &&
      this.messages === messages &&
      this.rows === attachments &&
      attachments.includes(row) &&
      sameRow() &&
      (!getDownloadToken || getDownloadToken(attachments) === token);
    const pending = { controller, current };
    this.pendingDownload = pending;
    try {
      if (!current()) return;
      const attachment = "data" in row ? row : await this.readAttachment(row, current);
      if (!attachment || !current()) return;
      this.reading = undefined;
      const event = downloadEvent(attachment);
      const sameFile = unchanged(attachment);
      pending.current = () => current() && event.detail.attachment === attachment && sameFile();
      // A host can take over the cancelable event, including at the viewer boundary.
      if (!this.dispatchEvent(event) || !pending.current()) return;
      if (!getDownloadToken) {
        triggerAttachmentDownload(attachment);
        return;
      }
      const guard = createAttachmentDownloadGuard({
        getDocumentToken: () => (pending.current() ? token : ""),
        confirm: () =>
          requestActionConfirmation(shadowRoot, {
            title: messages.attachmentsTitle,
            message: messages.confirmAttachmentDownload,
            action: messages.download,
            cancel: messages.cancel,
            escapeHint: messages.a11yDialogEscapeHint,
            trigger,
            signal: controller.signal,
          }),
        save: (selected) => {
          triggerAttachmentDownload(selected);
        },
      });
      await guard(event);
    } finally {
      if (this.pendingDownload === pending) {
        this.pendingDownload = undefined;
        this.reading = undefined;
      }
    }
  }

  render() {
    const { mail, attachments, messages } = this;
    return html`
      <div class="header">
        <span>${messages.attachmentsTitle}</span>
        ${countExceeded(attachments) ? nothing : html`<span class="count">${mail?.count ?? attachments.length}</span>`}
      </div>
      <div class="content">
        ${mail && mail.count === 0 ? html`<div class="empty">${messages.noAttachments}</div>` : nothing}
        ${mail && !this.rows.length ? nothing : renderAttachmentRows(this.rows, (att, trigger) => this.handleDownload(att, trigger), messages, this.failed, this.reading)}
      </div>
    `;
  }
}
