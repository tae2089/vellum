import {
  enMessages,
  type PageTextDiffResult,
  type VellumUiMessages,
  type VisualDiffResult,
} from "@vellum/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";

export type DiffViewMode = "side-by-side" | "overlay";

export function formatDiffSummary(
  textDiff: PageTextDiffResult | null,
  visualDiff: VisualDiffResult | null,
): string {
  const parts: string[] = [];
  if (textDiff) {
    parts.push(`+${textDiff.addedCount} / -${textDiff.removedCount}`);
  }
  if (visualDiff) {
    parts.push(`${(visualDiff.changeRatio * 100).toFixed(1)}% px changed`);
  }
  return parts.join(" · ") || "No diff loaded";
}

export function renderDiffContent(
  mode: DiffViewMode,
  textDiff: PageTextDiffResult | null,
  beforeLabel: string,
  afterLabel: string,
) {
  if (!textDiff || textDiff.ops.length === 0) {
    return html`<div class="empty">No text differences to display.</div>`;
  }
  const isLineMode = textDiff.unit
    ? textDiff.unit === "line"
    : !textDiff.ops.some((op) => /^\s+$/.test(op.value));

  const renderOps = (ops: PageTextDiffResult["ops"]) =>
    isLineMode
      ? ops.map((op) => html`<div class="line op-${op.kind}">${op.value || "\u00A0"}</div>`)
      : html`<div class="word-flow">${ops.map((op) => html`<span class="op op-${op.kind}">${op.value}</span>`)}</div>`;

  if (mode === "overlay") {
    return html`
      <div class="overlay-diff" data-mode="overlay" data-diff-unit=${isLineMode ? "line" : "word"}>
        ${renderOps(textDiff.ops)}
      </div>
    `;
  }

  const leftOps = textDiff.ops.filter((op) => op.kind !== "insert");
  const rightOps = textDiff.ops.filter((op) => op.kind !== "delete");
  return html`
    <div class="side-by-side" data-mode="side-by-side" data-diff-unit=${isLineMode ? "line" : "word"}>
      <section class="diff-col" data-side="before">
        <header>${beforeLabel}</header>
        <div class="col-body">${renderOps(leftOps)}</div>
      </section>
      <section class="diff-col" data-side="after">
        <header>${afterLabel}</header>
        <div class="col-body">${renderOps(rightOps)}</div>
      </section>
    </div>
  `;
}

@customElement("vellum-diff-viewer")
export class VellumDiffViewerElement extends LitElement {
  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      font-family: system-ui, -apple-system, sans-serif;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
      background: #ffffff;
      color: #0f172a;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 12px;
      background: #f1f5f9;
      border-bottom: 1px solid #cbd5e1;
      font-size: 12px;
    }
    .badges {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
    }
    .badge-add {
      color: #15803d;
      background: #dcfce7;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .badge-del {
      color: #b91c1c;
      background: #fee2e2;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .badge-px {
      color: #1d4ed8;
      background: #dbeafe;
      padding: 2px 6px;
      border-radius: 4px;
    }
    .mode-switch {
      display: flex;
      gap: 4px;
    }
    button {
      padding: 4px 10px;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      background: #ffffff;
      color: #0f172a;
      font-size: 12px;
      cursor: pointer;
    }
    button.active {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
    .side-by-side {
      display: grid;
      grid-template-columns: 1fr 1fr;
      flex: 1;
      min-height: 0;
    }
    .diff-col {
      display: flex;
      flex-direction: column;
      border-right: 1px solid #e2e8f0;
      min-width: 0;
    }
    .diff-col:last-child {
      border-right: none;
    }
    .diff-col header {
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 600;
      background: #f8fafc;
      border-bottom: 1px solid #e2e8f0;
    }
    .col-body,
    .overlay-diff {
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 12px;
      line-height: 1.5;
      overflow: auto;
    }
    .op-insert {
      background: #dcfce7;
      color: #14532d;
    }
    .op-delete {
      background: #fee2e2;
      color: #7f1d1d;
      text-decoration: line-through;
    }
    .overlay-diff .op,
    .word-flow .op {
      display: inline;
      white-space: pre-wrap;
      padding: 1px 2px;
      border-radius: 2px;
    }
    .word-flow {
      white-space: pre-wrap;
    }
    .line {
      white-space: pre-wrap;
      min-height: 1.5em;
    }
    .empty {
      padding: 16px;
      color: #64748b;
      font-size: 12px;
    }
  `;

  @property({ type: String, reflect: true }) mode: DiffViewMode = "side-by-side";
  @property({ type: String, attribute: "before-label" }) beforeLabel = "Original";
  @property({ type: String, attribute: "after-label" }) afterLabel = "Revised";
  @property({ attribute: false }) textDiff: PageTextDiffResult | null = null;
  @property({ attribute: false }) visualDiff: VisualDiffResult | null = null;
  @property({ attribute: false }) messages: VellumUiMessages = enMessages.ui;

  render() {
    return html`
      <div class="header">
        <div class="badges">
          ${
            this.textDiff
              ? html`
                  <span class="badge-add">+${this.textDiff.addedCount}</span>
                  <span class="badge-del">-${this.textDiff.removedCount}</span>
                `
              : nothing
          }
          ${
            this.visualDiff
              ? html`<span class="badge-px">${(this.visualDiff.changeRatio * 100).toFixed(1)}% px</span>`
              : nothing
          }
        </div>
        <div class="mode-switch">
          <button
            type="button"
            data-diff-mode="side-by-side"
            class=${this.mode === "side-by-side" ? "active" : ""}
            aria-pressed=${this.mode === "side-by-side"}
            @click=${() => {
              this.mode = "side-by-side";
            }}
          >
            ${this.messages.diffSideBySide}
          </button>
          <button
            type="button"
            data-diff-mode="overlay"
            class=${this.mode === "overlay" ? "active" : ""}
            aria-pressed=${this.mode === "overlay"}
            @click=${() => {
              this.mode = "overlay";
            }}
          >
            ${this.messages.diffOverlay}
          </button>
        </div>
      </div>
      ${renderDiffContent(this.mode, this.textDiff, this.beforeLabel, this.afterLabel)}
    `;
  }
}
