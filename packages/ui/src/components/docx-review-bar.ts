import {
  type DocxChangeDecision,
  type DocxComment,
  type DocxTrackedChange,
  getMessages,
  type VellumLocale,
} from "@vellum-sdk/core";
import { css, html, LitElement, type PropertyValues, type TemplateResult } from "lit";
import {
  type DocxBulkReviewAction,
  DocxBulkReviewConfirmation,
} from "../controllers/confirmation-guards.js";
import { actionConfirmationStyles } from "../styles/action-confirmation-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import { requestActionConfirmation } from "./action-confirmation.js";

export class VellumDocxReviewBarElement extends LitElement {
  static properties = {
    changes: { attribute: false },
    documentId: { attribute: "document-id" },
    comments: { attribute: false },
    locale: { type: String },
    draftComment: { state: true },
  };

  static styles = [
    actionConfirmationStyles,
    touchTargetStyles,
    css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
      background: #1e293b;
      color: #e2e8f0;
      border: 1px solid #334155;
      border-radius: 10px;
      padding: 12px;
      box-sizing: border-box;
      font-size: 12px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
      flex-wrap: wrap;
    }
    .title {
      font-weight: 700;
      font-size: 13px;
      color: #38bdf8;
    }
    .bulk-actions {
      display: flex;
      gap: 6px;
    }
    .bulk-actions button, .actions button, .comment-form button {
      border: 1px solid #475569;
      background: #0f172a;
      color: #e2e8f0;
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    button.accept {
      border-color: #16a34a;
      color: #4ade80;
    }
    button.reject {
      border-color: #dc2626;
      color: #f87171;
    }
    .list {
      display: grid;
      gap: 6px;
      margin-bottom: 12px;
      max-height: 220px;
      overflow-y: auto;
    }
    .row {
      display: grid;
      gap: 4px;
      padding: 8px;
      border-radius: 6px;
      background: #0f172a;
      border-left: 3px solid #64748b;
    }
    .row.insert {
      border-left-color: #22c55e;
    }
    .row.delete {
      border-left-color: #ef4444;
    }
    .row-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      color: #94a3b8;
      font-size: 11px;
    }
    .badge {
      padding: 1px 6px;
      border-radius: 999px;
      font-weight: 600;
      font-size: 10px;
    }
    .badge.insert {
      background: #14532d;
      color: #86efac;
    }
    .badge.delete {
      background: #7f1d1d;
      color: #fca5a5;
    }
    .text-ins {
      color: #86efac;
      text-decoration: underline;
    }
    .text-del {
      color: #fca5a5;
      text-decoration: line-through;
    }
    .actions {
      display: flex;
      gap: 6px;
    }
    .comment-form {
      display: flex;
      gap: 6px;
      margin-top: 8px;
    }
    input[type="text"] {
      flex: 1;
      background: #0f172a;
      color: #e2e8f0;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 5px 8px;
      font-size: 12px;
    }
    .comment-item {
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 6px;
      padding: 6px 8px;
      font-size: 11px;
    }
  `,
  ];

  changes: DocxTrackedChange[] = [];
  /** Set when reusing the same change list across documents. */
  documentId = "";
  comments: DocxComment[] = [];
  locale: VellumLocale = "en";
  private draftComment = "";
  private pendingReview?: { controller: AbortController; isCurrent: () => boolean };

  protected override willUpdate(changed: PropertyValues): void {
    const pending = this.pendingReview;
    if (pending && (changed.has("changes") || changed.has("documentId") || !pending.isCurrent())) {
      pending.controller.abort();
    }
  }

  override disconnectedCallback(): void {
    this.pendingReview?.controller.abort();
    super.disconnectedCallback();
  }

  private emitDecision(id: string, decision: DocxChangeDecision): void {
    this.dispatchEvent(
      new CustomEvent("vellum-change-decision", {
        detail: { id, decision },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async requestBulk(action: DocxBulkReviewAction, event: Event): Promise<void> {
    const root = this.shadowRoot;
    if (!root || !this.isConnected || this.pendingReview || this.isUpdatePending) return;
    const { changes, documentId, locale } = this;
    const review = new DocxBulkReviewConfirmation();
    const summary = review.request(
      action,
      changes.map((change) => change.id),
    );
    if (!summary) return;

    // IDs are local to a document. Also guard against an in-place edit with the same ID.
    const snapshot = changes.map((change) => ({ item: change, ...change }));
    const isCurrent = () =>
      this.documentId === documentId &&
      this.locale === locale &&
      this.changes === changes &&
      changes.length === snapshot.length &&
      snapshot.every((before, index) => {
        const now = changes[index];
        return (
          now === before.item &&
          now.id === before.id &&
          now.status === before.status &&
          now.type === before.type &&
          now.text === before.text &&
          now.author === before.author &&
          now.date === before.date
        );
      });
    const controller = new AbortController();
    this.pendingReview = { controller, isCurrent };
    const ui = getMessages(locale).ui;
    const accept = action === "accept-all";
    const message = accept
      ? ui.bulkAcceptChangesConfirmMessage
      : ui.bulkRejectChangesConfirmMessage;
    try {
      const approved = await requestActionConfirmation(root, {
        title: ui.bulkReviewConfirmTitle,
        message: message.replace("{count}", String(summary.count)),
        action: accept ? ui.acceptAllChanges : ui.rejectAllChanges,
        cancel: ui.cancel,
        escapeHint: ui.a11yDialogEscapeHint,
        trigger: event.currentTarget as HTMLElement,
        signal: controller.signal,
      });
      if (!approved || controller.signal.aborted) return review.cancel();
      if (this.isUpdatePending || !isCurrent()) {
        this.requestUpdate();
        return review.cancel();
      }
      review.confirm(
        changes.map((change) => change.id),
        (decision) => {
          this.dispatchEvent(
            new CustomEvent(`vellum-${decision}`, { bubbles: true, composed: true }),
          );
        },
      );
    } finally {
      this.pendingReview = undefined;
    }
  }

  private handleAddComment(e: Event): void {
    e.preventDefault();
    const text = this.draftComment.trim();
    if (!text) return;
    this.dispatchEvent(
      new CustomEvent("vellum-add-comment", {
        detail: { text },
        bubbles: true,
        composed: true,
      }),
    );
    this.draftComment = "";
  }

  override render(): TemplateResult {
    const ui = getMessages(this.locale).ui;
    return html`
      <div class="header">
        <span class="title">${ui.trackChanges} (${this.changes.length})</span>
        <div class="bulk-actions">
          <button
            type="button"
            class="accept"
            ?disabled=${!this.changes.length}
            @click=${(event: Event) => this.requestBulk("accept-all", event)}
          >
            ${ui.acceptAllChanges}
          </button>
          <button
            type="button"
            class="reject"
            ?disabled=${!this.changes.length}
            @click=${(event: Event) => this.requestBulk("reject-all", event)}
          >
            ${ui.rejectAllChanges}
          </button>
        </div>
      </div>
      <div class="list">
        ${this.changes.map(
          (ch) => html`
            <div class="row ${ch.type}">
              <div class="row-top">
                <span class="badge ${ch.type}">${ch.type === "insert" ? ui.changeInsertBadge : ui.changeDeleteBadge}</span>
                <span>${ch.author} · ${ch.date}</span>
              </div>
              <div class=${ch.type === "insert" ? "text-ins" : "text-del"}>${ch.text}</div>
              <div class="actions">
                <button
                  type="button"
                  class="accept"
                  @click=${() => this.emitDecision(ch.id, "accept")}
                >
                  ${ui.acceptChange}
                </button>
                <button
                  type="button"
                  class="reject"
                  @click=${() => this.emitDecision(ch.id, "reject")}
                >
                  ${ui.rejectChange}
                </button>
              </div>
            </div>
          `,
        )}
      </div>
      <div class="title" style="margin-bottom: 6px;">${ui.wordComments} (${this.comments.length})</div>
      <div class="list" style="max-height: 120px;">
        ${this.comments.map(
          (c) => html`
            <div class="comment-item">
              <b>${c.author}</b> <span style="color:#94a3b8;">${c.date}</span>
              <div>${c.text}</div>
            </div>
          `,
        )}
      </div>
      <form class="comment-form" @submit=${this.handleAddComment}>
        <input
          type="text"
          .value=${this.draftComment}
          @input=${(e: Event) => {
            this.draftComment = (e.target as HTMLInputElement).value;
          }}
          placeholder=${ui.wordComments}
        />
        <button type="submit">+</button>
      </form>
    `;
  }
}

if (!customElements.get("vellum-docx-review-bar")) {
  customElements.define("vellum-docx-review-bar", VellumDocxReviewBarElement);
}
