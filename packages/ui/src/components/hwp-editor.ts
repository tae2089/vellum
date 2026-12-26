import {
  getMessages,
  type HwpEditOperation,
  type HwpExportFormat,
  type HwpExportOptions,
  type HwpExportResult,
  type VellumLocale,
} from "@vellum/core";
import { css, html, LitElement, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { dispatchLocalDetail } from "../controllers/local-detail.js";

export interface HwpExportEventDetail extends HwpExportOptions {
  requestId: number;
  hasUnappliedChanges: boolean;
}

/**
 * Standalone HWP 5.0 / HWPX / HML inline editor component powered by `@rhwp/core` (#1049, #1158).
 * Emits typed `hwp-edit`, `hwp-export`, and `hwp-export-pdf` events without bloating `<vellum-viewer>`.
 */
@customElement("vellum-hwp-editor")
export class VellumHwpEditorElement extends LitElement {
  static styles = css`
    :host { display: flex; flex-direction: column; border: 1px solid #cbd5e1; border-radius: 8px; overflow: hidden; font-family: system-ui, -apple-system, sans-serif; background: #fff; color: #0f172a; }
    .toolbar { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 10px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; align-items: center; }
    .toolbar button { padding: 4px 9px; border: 1px solid #cbd5e1; background: #fff; border-radius: 5px; font-size: 12px; cursor: pointer; }
    .toolbar button:hover { background: #eff6ff; border-color: #3b82f6; }
    .toolbar button.apply-btn { background: #2563eb; color: #fff; border-color: #1d4ed8; font-weight: 600; }
    .toolbar button.apply-btn:disabled { opacity: 0.45; cursor: default; }
    .toolbar input { padding: 4px 8px; border: 1px solid #cbd5e1; border-radius: 5px; font-size: 12px; }
    .banner { padding: 8px 10px; background: #fef3c7; color: #92400e; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; border-bottom: 1px solid #fde68a; }
    .banner[role="status"] { background: #eff6ff; color: #1e40af; border-color: #bfdbfe; }
    .canvas-area { padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    textarea { width: 100%; min-height: 120px; box-sizing: border-box; padding: 8px; border: 1px solid #cbd5e1; border-radius: 6px; font-size: 13px; line-height: 1.5; }
  `;

  @property({ type: String }) locale: VellumLocale = "ko";
  @property({ type: String }) paragraphText = "";
  @property({ type: Number }) sectionIndex = 0;
  @property({ type: Number }) paraIndex = 0;

  private nextRequestId = 0;
  private pendingExport?: number;
  private warnings: string[] = [];
  @state() private reportState: "idle" | "reported" | "unavailable" = "idle";

  /** Legacy warning-only input. Use setExportReport to distinguish empty and absent reports. */
  @property({ type: Array })
  get contentLossWarnings(): string[] {
    return this.warnings;
  }

  set contentLossWarnings(items: string[]) {
    this.warnings = items ?? [];
    this.reportState = "idle";
    this.pendingExport = undefined;
  }

  /** Apply the report from the matching hwp-export event, ignoring superseded requests. */
  setExportReport(requestId: number, contentLoss: HwpExportResult["contentLoss"]): void {
    if (this.pendingExport === undefined || this.pendingExport !== requestId) return;
    this.contentLossWarnings = contentLoss ? [...contentLoss.items] : [];
    this.reportState = contentLoss ? "reported" : "unavailable";
  }

  @state() private draftText = "";
  @state() private dirty = false;
  @state() private unsavedWarning = false;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("paragraphText") && !this.dirty) {
      this.draftText = this.paragraphText;
    }
  }

  // Keep the input as the only source of the password, outside Lit's reactive state.
  private get passwordInput() {
    return this.shadowRoot?.querySelector<HTMLInputElement>('input[type="password"]');
  }

  private clearPassword(): void {
    const input = this.passwordInput;
    if (input) input.value = "";
  }

  override disconnectedCallback(): void {
    this.clearPassword();
    super.disconnectedCallback();
  }

  private emitEdit(command: HwpEditOperation): void {
    this.dispatchEvent(
      new CustomEvent("hwp-edit", { detail: command, bubbles: true, composed: true }),
    );
  }

  private applyTextEdit(): void {
    this.emitEdit({
      op: "replaceParagraphText",
      sectionIndex: this.sectionIndex,
      paraIndex: this.paraIndex,
      text: this.draftText,
    });
    this.paragraphText = this.draftText;
    this.dirty = false;
    this.unsavedWarning = false;
  }

  private emitExport(format: HwpExportFormat): void {
    this.contentLossWarnings = [];
    this.pendingExport = ++this.nextRequestId;
    if (this.dirty) {
      this.unsavedWarning = true;
    }
    const detail: HwpExportEventDetail = {
      requestId: this.pendingExport,
      format,
      password: this.passwordInput?.value || undefined,
      includeReport: true,
      hasUnappliedChanges: this.dirty,
    };
    this.clearPassword();
    dispatchLocalDetail<HwpExportEventDetail>(this, "hwp-export", detail);
  }

  private emitPdfExport(): void {
    this.clearPassword();
    this.contentLossWarnings = [];
    if (this.dirty) {
      this.unsavedWarning = true;
    }
    this.dispatchEvent(
      new CustomEvent("hwp-export-pdf", {
        detail: { hasUnappliedChanges: this.dirty },
        bubbles: true,
        composed: true,
      }),
    );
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
          class="apply-btn"
          ?disabled=${!this.dirty}
          @click=${() => this.applyTextEdit()}
        >${ui.hwpApplyText ?? "Apply Text"}</button>
        <button
          type="button"
          aria-label=${boldLabel}
          title=${boldLabel}
          @click=${() => this.emitEdit({ op: "applyCharFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, start: 0, end: this.draftText.length, format: { bold: true } })}
        ><b>B</b></button>
        <button
          type="button"
          aria-label=${italicLabel}
          title=${italicLabel}
          @click=${() => this.emitEdit({ op: "applyCharFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, start: 0, end: this.draftText.length, format: { italic: true } })}
        ><i>I</i></button>
        <button
          type="button"
          aria-label=${underlineLabel}
          title=${underlineLabel}
          @click=${() => this.emitEdit({ op: "applyCharFormat", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, start: 0, end: this.draftText.length, format: { underline: true } })}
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
          @click=${() => this.emitEdit({ op: "insertParagraph", sectionIndex: this.sectionIndex, paraIndex: this.paraIndex, text: this.draftText })}
        >${ui.hwpInsertParagraph ?? "+Para"}</button>
        <input
          type="password"
          autocomplete="new-password"
          placeholder=${ui.hwpPasswordPlaceholder ?? "Password"}
        />
        <button type="button" @click=${() => this.emitExport("hwp")}>${ui.hwpExportHwp ?? "HWP"}</button>
        <button type="button" @click=${() => this.emitExport("hwpx")}>${ui.hwpExportHwpx ?? "HWPX"}</button>
        <button type="button" @click=${() => this.emitExport("hml")}>${ui.hwpExportHml ?? "HML"}</button>
        <button type="button" @click=${() => this.emitPdfExport()}>${ui.hwpExportPdf ?? "PDF"}</button>
      </div>
    `;
  }

  private renderReport(ui: ReturnType<typeof getMessages>["ui"]) {
    if (this.reportState === "unavailable") {
      return html`<div class="banner" role="alert">${ui.hwpContentLossUnavailable}</div>`;
    }
    if (this.contentLossWarnings.length === 0) {
      if (this.reportState === "idle") return "";
      return html`<div class="banner" role="status">${ui.hwpContentLossNone}</div>`;
    }
    return html`<div class="banner" role="alert">
      ${ui.hwpContentLossWarning} ${this.contentLossWarnings.join(" · ")}
    </div>`;
  }

  override render() {
    const ui = getMessages(this.locale).ui;
    return html`
      ${this.renderToolbar(ui)}
      ${
        this.unsavedWarning
          ? html`<div class="banner unsaved-warning" role="alert">
              ${ui.hwpUnsavedTextWarning ?? "You have unapplied text changes. Click 'Apply Text' before exporting."}
            </div>`
          : ""
      }
      ${this.renderReport(ui)}
      <div class="canvas-area">
        <textarea
          aria-label=${ui.hwpParagraphEditorLabel ?? "HWP paragraph editor"}
          .value=${this.draftText}
          @input=${(e: Event) => {
            this.draftText = (e.target as HTMLTextAreaElement).value;
            this.dirty = this.draftText !== this.paragraphText;
            if (!this.dirty) this.unsavedWarning = false;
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
