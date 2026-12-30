import {
  enMessages,
  type PageTextDiffResult,
  type VellumUiMessages,
  type VisualDiffResult,
} from "@vellum-sdk/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";

export type DiffViewMode = "side-by-side" | "overlay";

export function formatDiffSummary(
  textDiff: PageTextDiffResult | null,
  visualDiff: VisualDiffResult | null,
  messages: VellumUiMessages = enMessages.ui,
): string {
  const parts: string[] = [];
  if (textDiff) {
    parts.push(`+${textDiff.addedCount} / -${textDiff.removedCount}`);
  }
  if (visualDiff) {
    parts.push(`${(visualDiff.changeRatio * 100).toFixed(1)}% px changed`);
  }
  return parts.join(" · ") || (messages.diffNoDiffLoaded ?? "No diff loaded");
}

export interface AlignedSideBySideLines {
  left: Array<PageTextDiffResult["ops"][number] | null>;
  right: Array<PageTextDiffResult["ops"][number] | null>;
}

/** Pairs consecutive delete/insert hunks with spacers so equal lines stay aligned row-for-row. */
export function alignSideBySideLines(ops: PageTextDiffResult["ops"]): AlignedSideBySideLines {
  const left: Array<PageTextDiffResult["ops"][number] | null> = [];
  const right: Array<PageTextDiffResult["ops"][number] | null> = [];
  let i = 0;
  while (i < ops.length) {
    const op = ops[i];
    if (!op) break;
    if (op.kind === "equal") {
      left.push(op);
      right.push(op);
      i += 1;
      continue;
    }
    const deletes: PageTextDiffResult["ops"] = [];
    const inserts: PageTextDiffResult["ops"] = [];
    while (i < ops.length && ops[i]?.kind !== "equal") {
      const current = ops[i];
      if (current?.kind === "delete") deletes.push(current);
      else if (current?.kind === "insert") inserts.push(current);
      i += 1;
    }
    const maxLen = Math.max(deletes.length, inserts.length);
    for (let k = 0; k < maxLen; k++) {
      left.push(deletes[k] ?? null);
      right.push(inserts[k] ?? null);
    }
  }
  return { left, right };
}

function renderAlignedLines(ops: Array<PageTextDiffResult["ops"][number] | null>) {
  return ops.map((op) =>
    op
      ? html`<div class="line op-${op.kind}">${op.value || "\u00A0"}</div>`
      : html`<div class="line op-spacer" aria-hidden="true">\u00A0</div>`,
  );
}

export function renderDiffContent(
  mode: DiffViewMode,
  textDiff: PageTextDiffResult | null,
  beforeLabel: string,
  afterLabel: string,
  emptyLabel = enMessages.ui.diffNoTextDifferences ?? "No text differences to display.",
) {
  if (!textDiff || textDiff.ops.length === 0) {
    return html`<div class="empty">${emptyLabel}</div>`;
  }
  const unit =
    textDiff.unit ?? (textDiff.ops.some((op) => /^\s+$/.test(op.value)) ? "word" : "line");
  const isLineMode = unit === "line";

  const renderOps = (ops: PageTextDiffResult["ops"]) =>
    isLineMode
      ? ops.map((op) => html`<div class="line op-${op.kind}">${op.value || "\u00A0"}</div>`)
      : html`<div class="word-flow">${ops.map((op) => html`<span class="op op-${op.kind}">${op.value}</span>`)}</div>`;

  if (mode === "overlay") {
    return html`
      <div class="overlay-diff" data-mode="overlay" data-diff-unit=${unit}>
        ${renderOps(textDiff.ops)}
      </div>
    `;
  }

  const aligned = isLineMode ? alignSideBySideLines(textDiff.ops) : null;
  const leftOps = aligned ? null : textDiff.ops.filter((op) => op.kind !== "insert");
  const rightOps = aligned ? null : textDiff.ops.filter((op) => op.kind !== "delete");
  return html`
    <div class="side-by-side" data-mode="side-by-side" data-diff-unit=${unit}>
      <section class="diff-col" data-side="before">
        <header>${beforeLabel}</header>
        <div class="col-body">${aligned ? renderAlignedLines(aligned.left) : renderOps(leftOps ?? [])}</div>
      </section>
      <section class="diff-col" data-side="after">
        <header>${afterLabel}</header>
        <div class="col-body">${aligned ? renderAlignedLines(aligned.right) : renderOps(rightOps ?? [])}</div>
      </section>
    </div>
  `;
}

@customElement("vellum-diff-viewer")
export class VellumDiffViewerElement extends LitElement {
  static styles = [
    css`
    :host {
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      width: 100%;
      height: 100%;
      font-family: system-ui, -apple-system, sans-serif;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 8px;
      overflow: hidden;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
    }
    .header {
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 12px;
      background: var(--vellum-tool-raised, #f1f5f9);
      border-bottom: 1px solid var(--vellum-tool-border, #cbd5e1);
      font-size: 12px;
    }
    .badges {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
    }
    .badge-add {
      color: var(--vellum-tool-ok-text, #15803d);
      background: var(--vellum-tool-ok-bg, #dcfce7);
      padding: 2px 6px;
      border-radius: 4px;
    }
    .badge-del {
      color: var(--vellum-tool-err-text, #b91c1c);
      background: var(--vellum-tool-err-bg, #fee2e2);
      padding: 2px 6px;
      border-radius: 4px;
    }
    .badge-px {
      color: var(--vellum-tool-accent, var(--vellum-accent, #0e6b52));
      background: var(--vellum-tool-info-bg, var(--vellum-accent-soft, #dcefe7));
      padding: 2px 6px;
      border-radius: 4px;
    }
    .mode-switch {
      display: flex;
      gap: 4px;
    }
    button {
      padding: 4px 10px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 6px;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
      font-size: 12px;
      cursor: pointer;
    }
    button.active {
      background: var(--vellum-accent, #0e6b52);
      border-color: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
    }
    .side-by-side {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
    }
    .diff-col {
      display: flex;
      flex-direction: column;
      border-right: 1px solid var(--vellum-tool-divider, #e2e8f0);
      min-width: 0;
    }
    .diff-col:last-child {
      border-right: none;
    }
    .diff-col header {
      position: sticky;
      top: 0;
      z-index: 1;
      flex-shrink: 0;
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 600;
      background: var(--vellum-tool-raised, #f8fafc);
      border-bottom: 1px solid var(--vellum-tool-divider, #e2e8f0);
    }
    .col-body {
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 12px;
      line-height: 1.5;
    }
    .overlay-diff {
      flex: 1;
      min-height: 0;
      padding: 10px 12px;
      font-family: ui-monospace, SFMono-Regular, monospace;
      font-size: 12px;
      line-height: 1.5;
      overflow: auto;
    }
    .op-spacer {
      background: var(--vellum-tool-raised, #f8fafc);
      user-select: none;
    }
    .op-insert {
      background: var(--vellum-tool-ok-bg, #dcfce7);
      color: var(--vellum-tool-ok-text, #14532d);
    }
    .op-delete {
      background: var(--vellum-tool-err-bg, #fee2e2);
      color: var(--vellum-tool-err-text, #7f1d1d);
      text-decoration: line-through;
    }
    .overlay-diff .op,
    .word-flow .op {
      display: inline;
      white-space: pre-wrap;
      padding: 1px 2px;
      border-radius: 2px;
    }
    [data-diff-unit="grapheme"] .op {
      padding-inline: 0;
    }
    .word-flow {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .line {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      min-height: 1.5em;
    }
    .empty {
      padding: 16px;
      color: var(--vellum-tool-muted, #64748b);
      font-size: 12px;
    }
  `,
    touchTargetStyles,
  ];

  @property({ type: String, reflect: true }) mode: DiffViewMode = "side-by-side";
  @property({ type: String, attribute: "before-label" }) beforeLabel = "";
  @property({ type: String, attribute: "after-label" }) afterLabel = "";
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
      ${renderDiffContent(
        this.mode,
        this.textDiff,
        this.beforeLabel || this.messages.diffBeforeLabel || "Original",
        this.afterLabel || this.messages.diffAfterLabel || "Revised",
        this.messages.diffNoTextDifferences,
      )}
    `;
  }
}
