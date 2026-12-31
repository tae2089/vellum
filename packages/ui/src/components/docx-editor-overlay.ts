import { type DocxParagraphEdit, getMessages, type VellumLocale } from "@vellum-sdk/core";
import { css, html, LitElement, type TemplateResult } from "lit";
import {
  cloneDocxParagraphs,
  DocxEditorHistory,
  normalizeDocxParagraphs,
} from "./docx-editor-history.js";

export type DocxParagraphAlign = "left" | "center" | "right";

export interface DocxEditorParagraphItem {
  index: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  align?: DocxParagraphAlign;
  spacingBeforePt?: number;
  spacingAfterPt?: number;
}

export class VellumDocxEditorOverlayElement extends LitElement {
  static properties = {
    paragraphs: { attribute: false },
    locale: { type: String },
  };

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
      background: #ffffff;
      color: #0f172a;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      padding: 12px;
      box-sizing: border-box;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
      font-size: 13px;
      font-weight: 700;
      gap: 8px;
    }
    .header-tools {
      display: flex;
      gap: 4px;
      align-items: center;
    }
    .list {
      display: grid;
      gap: 8px;
      max-height: 300px;
      overflow-y: auto;
    }
    .item {
      display: grid;
      gap: 4px;
      padding: 8px;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      background: #f8fafc;
    }
    .item-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: #475569;
      gap: 6px;
      flex-wrap: wrap;
    }
    .style-toggles {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
    }
    textarea {
      width: 100%;
      min-height: 44px;
      resize: vertical;
      font: inherit;
      font-size: 12px;
      padding: 6px;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      box-sizing: border-box;
    }
    .spacing-input { width: 42px; padding: 2px 4px; border: 1px solid #cbd5e1; border-radius: 4px; font-size: 11px; text-align: right; }
  button {
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #0f172a;
      border-radius: 5px;
      padding: 4px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    button[aria-pressed="true"] {
      background: #dbeafe;
      border-color: #2563eb;
      color: #1d4ed8;
      font-weight: 700;
    }
    button.danger {
      color: #b91c1c;
      border-color: #fecaca;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
      margin-top: 10px;
    }
    button.primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
  `;

  private _paragraphs: DocxEditorParagraphItem[] = [];
  private initialParagraphs: DocxEditorParagraphItem[] = [];
  private internalUpdate = false;
  locale: VellumLocale = "en";
  private history = new DocxEditorHistory();

  get paragraphs(): DocxEditorParagraphItem[] {
    return this._paragraphs;
  }

  set paragraphs(next: DocxEditorParagraphItem[]) {
    if (!this.internalUpdate) {
      this.history.reset();
      this.initialParagraphs = cloneDocxParagraphs(next);
    }
    this._paragraphs = cloneDocxParagraphs(next);
    this.requestUpdate?.();
  }

  private setInternalParagraphs(next: DocxEditorParagraphItem[]): void {
    this.internalUpdate = true;
    try {
      this._paragraphs = next;
      this.requestUpdate?.();
    } finally {
      this.internalUpdate = false;
    }
  }

  private commitSnapshot(next: DocxEditorParagraphItem[]): void {
    this.history.recordSnapshot(this._paragraphs, next);
    this.setInternalParagraphs(next);
  }

  get canUndo(): boolean {
    return this.history.canUndo;
  }

  get canRedo(): boolean {
    return this.history.canRedo;
  }

  undo(): boolean {
    const prev = this.history.undo(this._paragraphs);
    if (!prev) return false;
    this.setInternalParagraphs(prev);
    return true;
  }

  redo(): boolean {
    const next = this.history.redo(this._paragraphs);
    if (!next) return false;
    this.setInternalParagraphs(next);
    return true;
  }

  updateParagraphText(index: number, text: string): void {
    const next = this.history.recordTextEdit(this._paragraphs, index, text);
    if (next) this.setInternalParagraphs(next);
  }

  toggleParagraphStyle(index: number, style: "bold" | "italic" | "underline"): void {
    this.commitSnapshot(
      this._paragraphs.map((p) => (p.index === index ? { ...p, [style]: !p[style] } : p)),
    );
  }

  setParagraphAlign(index: number, align: DocxParagraphAlign): void {
    this.commitSnapshot(this._paragraphs.map((p) => (p.index === index ? { ...p, align } : p)));
  }

  setParagraphSpacing(
    index: number,
    field: "spacingBeforePt" | "spacingAfterPt",
    raw: string,
  ): void {
    const val = Math.max(0, Math.min(200, Math.round((Number(raw) || 0) * 10) / 10));
    this.commitSnapshot(
      this._paragraphs.map((p) => (p.index === index ? { ...p, [field]: val } : p)),
    );
  }

  autoTidyParagraphs(): void {
    this.commitSnapshot(normalizeDocxParagraphs(this._paragraphs));
  }

  addParagraph(text = ""): void {
    const maxCurrent = this._paragraphs.reduce((max, p) => Math.max(max, p.index), -1);
    const maxInitial = this.initialParagraphs.reduce((max, p) => Math.max(max, p.index), -1);
    const nextIdx = Math.max(maxCurrent, maxInitial) + 1;
    this.commitSnapshot([...this._paragraphs, { index: nextIdx, text, align: "left" }]);
  }

  deleteParagraph(index: number): void {
    if (this._paragraphs.length <= 0) return;
    const filtered = this._paragraphs.filter((p) => p.index !== index);
    if (filtered.length === this._paragraphs.length) return;
    this.commitSnapshot(filtered);
  }

  private isParagraphUnchanged(p: DocxEditorParagraphItem, orig: DocxEditorParagraphItem): boolean {
    return (
      p.text === orig.text &&
      p.bold === orig.bold &&
      p.italic === orig.italic &&
      p.underline === orig.underline &&
      p.align === orig.align &&
      p.spacingBeforePt === orig.spacingBeforePt &&
      p.spacingAfterPt === orig.spacingAfterPt
    );
  }

  collectEdits(): DocxParagraphEdit[] {
    const origMap = new Map(this.initialParagraphs.map((p) => [p.index, p]));
    const currentIds = new Set(this._paragraphs.map((p) => p.index));
    const edits: DocxParagraphEdit[] = this._paragraphs.map((p) => {
      const orig = origMap.get(p.index);
      const base: DocxParagraphEdit = {
        index: p.index,
        text: p.text,
        ...(p.bold !== undefined ? { bold: p.bold } : {}),
        ...(p.italic !== undefined ? { italic: p.italic } : {}),
        ...(p.underline !== undefined ? { underline: p.underline } : {}),
        ...(p.align !== undefined ? { align: p.align } : {}),
        ...(p.spacingBeforePt !== undefined ? { spacingBeforePt: p.spacingBeforePt } : {}),
        ...(p.spacingAfterPt !== undefined ? { spacingAfterPt: p.spacingAfterPt } : {}),
      };
      if (!orig) return { ...base, action: "add" };
      if (this.isParagraphUnchanged(p, orig)) return { ...base, unchanged: true };
      return base;
    });
    for (const orig of this.initialParagraphs) {
      if (!currentIds.has(orig.index)) {
        edits.push({ index: orig.index, text: "", action: "delete" });
      }
    }
    return edits;
  }

  handleSave(): void {
    this.dispatchEvent(
      new CustomEvent<DocxParagraphEdit[]>("vellum-docx-save", {
        detail: this.collectEdits(),
        bubbles: true,
        composed: true,
      }),
    );
  }

  handleCancel(): void {
    this.dispatchEvent(
      new CustomEvent("vellum-docx-cancel", {
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderParagraphItem(p: DocxEditorParagraphItem, labelPrefix: string): TemplateResult {
    const align = p.align ?? "left";
    const textStyle = `font-weight:${p.bold ? "700" : "400"};font-style:${
      p.italic ? "italic" : "normal"
    };text-decoration:${p.underline ? "underline" : "none"};text-align:${align};`;
    return html`
      <div class="item" data-paragraph-index=${p.index}>
        <div class="item-meta">
          <span>${labelPrefix} ${p.index + 1}</span>
          <div class="style-toggles">
            <button
              type="button"
              data-toggle-bold=${p.index}
              aria-pressed=${p.bold ? "true" : "false"}
              @click=${() => this.toggleParagraphStyle(p.index, "bold")}
            >B</button>
            <button
              type="button"
              data-toggle-italic=${p.index}
              aria-pressed=${p.italic ? "true" : "false"}
              @click=${() => this.toggleParagraphStyle(p.index, "italic")}
            >I</button>
            <button
              type="button"
              data-toggle-underline=${p.index}
              aria-pressed=${p.underline ? "true" : "false"}
              @click=${() => this.toggleParagraphStyle(p.index, "underline")}
            >U</button>
            ${(["left", "center", "right"] as const).map(
              (a) => html`
                <button
                  type="button"
                  data-align=${a}
                  data-align-index=${p.index}
                  aria-pressed=${align === a ? "true" : "false"}
                  @click=${() => this.setParagraphAlign(p.index, a)}
                >${a === "left" ? "L" : a === "center" ? "C" : "R"}</button>
              `,
            )}
            <input type="number" class="spacing-input" data-space-before=${p.index} min="0" max="200" step="2" aria-label="Before (pt)" .value=${String(p.spacingBeforePt ?? 0)} @change=${(e: Event) => this.setParagraphSpacing(p.index, "spacingBeforePt", (e.target as HTMLInputElement).value)} />
            <input type="number" class="spacing-input" data-space-after=${p.index} min="0" max="200" step="2" aria-label="After (pt)" .value=${String(p.spacingAfterPt ?? 0)} @change=${(e: Event) => this.setParagraphSpacing(p.index, "spacingAfterPt", (e.target as HTMLInputElement).value)} />
            <button
              type="button"
              class="danger"
              data-delete-paragraph=${p.index}
              @click=${() => this.deleteParagraph(p.index)}
            >×</button>
          </div>
        </div>
        <textarea
          aria-label="${labelPrefix} ${p.index + 1}"
          style=${textStyle}
          .value=${p.text}
          @input=${(e: Event) =>
            this.updateParagraphText(p.index, (e.target as HTMLTextAreaElement).value)}
        ></textarea>
      </div>
    `;
  }

  protected render(): TemplateResult {
    const ui = getMessages(this.locale).ui;
    return html`
      <div class="header">
        <span>${ui.docxEditorTitle}</span>
        <div class="header-tools">
          <button
            type="button"
            data-action="docx-undo"
            ?disabled=${!this.canUndo}
            @click=${() => this.undo()}
          >${ui.undo}</button>
          <button
            type="button"
            data-action="docx-redo"
            ?disabled=${!this.canRedo}
            @click=${() => this.redo()}
          >${ui.redo}</button>
          <button type="button" data-action="docx-auto-tidy" @click=${() => this.autoTidyParagraphs()}>${this.locale === "ko" ? "자동 보정" : "Auto-tidy"}</button>
          <button
            type="button"
            data-action="docx-add-paragraph"
            @click=${() => this.addParagraph("")}
          >+ ${ui.docxEditorParagraph}</button>
        </div>
      </div>
      <div class="list">
        ${this.paragraphs.map((p) => this.renderParagraphItem(p, ui.docxEditorParagraph))}
      </div>
      <div class="actions">
        <button type="button" data-action="docx-cancel" @click=${() => this.handleCancel()}>
          ${ui.docxEditorCancel}
        </button>
        <button
          type="button"
          class="primary"
          data-action="docx-save"
          @click=${() => this.handleSave()}
        >
          ${ui.docxEditorSave}
        </button>
      </div>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-docx-editor-overlay")) {
  customElements.define("vellum-docx-editor-overlay", VellumDocxEditorOverlayElement);
}
