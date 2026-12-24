import { type DocxParagraphEdit, getMessages, type VellumLocale } from "@vellum/core";
import { css, html, LitElement, type TemplateResult } from "lit";

export interface DocxEditorParagraphItem {
  index: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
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
    }
    .list {
      display: grid;
      gap: 8px;
      max-height: 280px;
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
    }
    .style-toggles {
      display: flex;
      gap: 4px;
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
    button {
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #0f172a;
      border-radius: 5px;
      padding: 4px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    button[aria-pressed="true"] {
      background: #dbeafe;
      border-color: #2563eb;
      color: #1d4ed8;
      font-weight: 700;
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

  paragraphs: DocxEditorParagraphItem[] = [];
  locale: VellumLocale = "en";

  updateParagraphText(index: number, text: string): void {
    this.paragraphs = this.paragraphs.map((p) => (p.index === index ? { ...p, text } : p));
  }

  toggleParagraphStyle(index: number, style: "bold" | "italic"): void {
    this.paragraphs = this.paragraphs.map((p) =>
      p.index === index ? { ...p, [style]: !p[style] } : p,
    );
  }

  collectEdits(): DocxParagraphEdit[] {
    return this.paragraphs.map((p) => ({
      index: p.index,
      text: p.text,
      ...(p.bold !== undefined ? { bold: p.bold } : {}),
      ...(p.italic !== undefined ? { italic: p.italic } : {}),
    }));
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

  protected render(): TemplateResult {
    const ui = getMessages(this.locale).ui;
    return html`
      <div class="header">
        <span>${ui.docxEditorTitle}</span>
      </div>
      <div class="list">
        ${this.paragraphs.map(
          (p) => html`
            <div class="item" data-paragraph-index=${p.index}>
              <div class="item-meta">
                <span>${ui.docxEditorParagraph} ${p.index + 1}</span>
                <div class="style-toggles">
                  <button
                    type="button"
                    data-toggle-bold=${p.index}
                    aria-pressed=${p.bold ? "true" : "false"}
                    @click=${() => this.toggleParagraphStyle(p.index, "bold")}
                  >
                    B
                  </button>
                  <button
                    type="button"
                    data-toggle-italic=${p.index}
                    aria-pressed=${p.italic ? "true" : "false"}
                    @click=${() => this.toggleParagraphStyle(p.index, "italic")}
                  >
                    I
                  </button>
                </div>
              </div>
              <textarea
                aria-label="${ui.docxEditorParagraph} ${p.index + 1}"
                .value=${p.text}
                @input=${(e: Event) =>
                  this.updateParagraphText(p.index, (e.target as HTMLTextAreaElement).value)}
              ></textarea>
            </div>
          `,
        )}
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
