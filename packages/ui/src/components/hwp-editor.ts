import {
  getMessages,
  type HwpEditOperation,
  type HwpExportFormat,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators.js";

/**
 * Standalone HWP 5.0 / HWPX / HML inline editor component powered by `@rhwp/core` (#1049).
 * Emits typed `hwp-edit`, `hwp-export`, and `hwp-export-pdf` events without bloating `<vellum-viewer>`.
 */
@customElement("vellum-hwp-editor")
export class VellumHwpEditorElement extends LitElement {
  static styles = css`
    :host { display: flex; flex-direction: column; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; font-family: system-ui, -apple-system, sans-serif; background: #fff; color: #0f172a; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 10px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; align-items: center; }
    .toolbar button { padding: 4px 9px; border: 1px solid #cbd5e1; background: #fff; border-radius: 5px; font-size: 12px; cursor: pointer; }
    .toolbar button:hover { background: #eff6ff; border-color: #3b82f6; }
    .toolbar input { padding: 4px 8px; border: 1px solid #cbd5e1; border-radius: 5px; font-size: 12px; }
    .banner { padding: 6px 10px; background: #fef3c7; color: #92400e; font-size: 12px; border-bottom: 1px solid #fde68a; }
    .canvas-area { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    textarea { width: 100%; min-height: 120px; box-sizing: border-box; padding: 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 13px; line-height: 1.5; }
  `;

  @property({ type: String }) locale: VellumLocale = "ko";
  @property({ type: String }) paragraphText = "";
  @property({ type: Number }) sectionIndex = 0;
  @property({ type: Number }) paraIndex = 0;
  @property({ type: Array }) contentLossWarnings: string[] = [];

  @state() private password = "";

  private emitEdit(command: HwpEditOperation): void {
    this.dispatchEvent(
      new CustomEvent("hwp-edit", { detail: command, bubbles: true, composed: true }),
    );
  }

  private emitExport(format: HwpExportFormat): void {
    this.dispatchEvent(
      new CustomEvent("hwp-export", {
        detail: { format, password: this.password || undefined, includeReport: true },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private emitPdfExport(): void {
    this.dispatchEvent(new CustomEvent("hwp-export-pdf", { bubbles: true, composed: true }));
  }

  private renderToolbar(ui: ReturnType<typeof getMessages>["ui"]) {
    const boldLabel = ui.hwpBold ?? "Bold";
    const italicLabel = ui.hwpItalic ?? "Italic";
    const underlineLabel = ui.hwpUnderline ?? "Underline";
    return html`
      <div class="toolbar" role="toolbar" aria-label=${ui.hwpEditorTitle ?? "HWP Editor"}>
        <strong>${ui.hwpEditorTitle ?? "HWP Editor"}</strong>
        <button
          type="button"
          aria-label=${boldLabel}
          title=${boldLabel}
          @click=${() => this.emitEdit({ op: "applyCharFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, start: 0, end: this.paragraphText.length, format: { bold: true } })}
        ><b>B</b></button>
        <button
          type="button"
          aria-label=${italicLabel}
          title=${italicLabel}
          @click=${() => this.emitEdit({ op: "applyCharFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, start: 0, end: this.paragraphText.length, format: { italic: true } })}
        ><i>I</i></button>
        <button
          type="button"
          aria-label=${underlineLabel}
          title=${underlineLabel}
          @click=${() => this.emitEdit({ op: "applyCharFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, start: 0, end: this.paragraphText.length, format: { underline: true } })}
        ><u>U</u></button>
        <button
          type="button"
          @click=${() => this.emitEdit({ op: "applyParaFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, format: { align: "center" } })}
        >${ui.hwpAlignCenter ?? "Center"}</button>
        <button
          type="button"
          @click=${() => this.emitEdit({ op: "createTable", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, rows: 2, cols: 2 })}
        >${ui.hwpInsertTable ?? "+Table"}</button>
        <button
          type="button"
          @click=${() => this.emitEdit({ op: "insertMemo", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, author: "user", text: "Memo" })}
        >${ui.hwpInsertMemo ?? "+Memo"}</button>
        <button
          type="button"
          @click=${() => this.emitEdit({ op: "insertParagraph", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, text: this.paragraphText })}
        >${ui.hwpInsertParagraph ?? "+Para"}</button>
        <input
          type="password"
          autocomplete="new-password"
          placeholder=${ui.hwpPasswordPlaceholder ?? "Password"}
          .value=${this.password}
          @input=${(e: Event) => {
            this.password = (e.target as HTMLInputElement).value;
          }}
        />
        <button type="button" @click=${() => this.emitExport("hwp")}>${ui.hwpExportHwp ?? "HWP"}</button>
        <button type="button" @click=${() => this.emitExport("hwpx")}>${ui.hwpExportHwpx ?? "HWPX"}</button>
        <button type="button" @click=${() => this.emitExport("hml")}>${ui.hwpExportHml ?? "HML"}</button>
        <button type="button" @click=${() => this.emitPdfExport()}>${ui.hwpExportPdf ?? "PDF"}</button>
      </div>
    `;
  }

  override render() {
    const ui = getMessages(this.locale).ui;
    return html`
      ${this.renderToolbar(ui)}
      ${
        this.contentLossWarnings.length > 0
          ? html`<div class="banner" role="alert">
              ${ui.hwpContentLossWarning ?? "Content-loss warnings:"}
              ${this.contentLossWarnings.join(" · ")}
            </div>`
          : ""
      }
      <div class="canvas-area">
        <textarea
          aria-label=${ui.hwpParagraphEditorLabel ?? "HWP paragraph editor"}
          .value=${this.paragraphText}
          @input=${(e: Event) => {
            this.paragraphText = (e.target as HTMLTextAreaElement).value;
          }}
        ></textarea>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-hwp-editor": VellumHwpEditorElement;
  }
}
