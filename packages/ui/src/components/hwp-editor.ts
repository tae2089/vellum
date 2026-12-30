import {
  getMessages,
  type HwpEditOperation,
  type HwpExportFormat,
  type HwpExportOptions,
  type HwpExportResult,
  isHwpEncryptionSupportedFormat,
  type VellumLocale,
} from "@vellum-sdk/core";
import { html, LitElement, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { dispatchLocalDetail } from "../controllers/local-detail.js";
import { hwpEditorStyles } from "../styles/hwp-editor-styles.js";
import { renderStyledSelect } from "./styled-select.js";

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
  static styles = hwpEditorStyles;

  @property({ type: String }) locale: VellumLocale = "ko";
  @property({ type: String }) paragraphText = "";
  @property({ type: Number }) sectionIndex = 0;
  @property({ type: Number }) paraIndex = 0;
  @property({ type: String }) exportFormat: HwpExportFormat = "hwp";

  private nextRequestId = 0;
  private pendingExport?: number;
  private warnings: string[] = [];
  @state() private reportState: "idle" | "reported" | "unavailable" = "idle";
  @state() private encryptionStatus: "idle" | "encrypted" | "plaintext" = "idle";
  @state() private passwordError: "none" | "mismatch" | "unsupported-hml" = "none";
  @state() private exportErrorMessage = "";

  /** Legacy warning-only input. Use setExportResult/setExportReport to distinguish empty and absent reports. */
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
    this.clearPasswords();
    this.contentLossWarnings = contentLoss ? [...contentLoss.items] : [];
    this.reportState = contentLoss ? "reported" : "unavailable";
    this.exportErrorMessage = "";
  }

  /** Apply report and encryption metadata from the matching hwp-export event (#1183). */
  setExportResult(
    requestId: number,
    result: Pick<HwpExportResult, "contentLoss" | "encrypted">,
  ): void {
    if (this.pendingExport === undefined || this.pendingExport !== requestId) return;
    this.setExportReport(requestId, result.contentLoss);
    this.encryptionStatus = result.encrypted ? "encrypted" : "plaintext";
  }

  /** Record a failed export, clear password fields, and invalidate the pending request (#1183). */
  setExportError(requestId: number, message?: string): void {
    if (this.pendingExport === undefined || this.pendingExport !== requestId) return;
    this.clearPasswords();
    this.pendingExport = undefined;
    this.reportState = "idle";
    this.encryptionStatus = "idle";
    this.exportErrorMessage = message ?? getMessages(this.locale).ui.hwpExportFailedNotice ?? "";
  }

  @state() private draftText = "";
  @state() private dirty = false;
  @state() private unsavedWarning = false;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("paragraphText") && !this.dirty) {
      this.draftText = this.paragraphText;
    }
    if (changed.has("exportFormat") && !isHwpEncryptionSupportedFormat(this.exportFormat)) {
      this.clearPasswords();
    }
  }

  // Keep password inputs as the only source of secret values, outside Lit's reactive state.
  private get passwordInput() {
    return this.shadowRoot?.querySelector<HTMLInputElement>('input[name="exportPassword"]');
  }

  private get confirmPasswordInput() {
    return this.shadowRoot?.querySelector<HTMLInputElement>('input[name="confirmExportPassword"]');
  }

  private clearPasswords(): void {
    const pw = this.passwordInput;
    const confirm = this.confirmPasswordInput;
    if (pw) pw.value = "";
    if (confirm) confirm.value = "";
  }

  private resetExportNotices(): void {
    this.contentLossWarnings = [];
    this.encryptionStatus = "idle";
    this.passwordError = "none";
    this.exportErrorMessage = "";
  }

  override disconnectedCallback(): void {
    this.clearPasswords();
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

  private handleFormatChange(event: Event): void {
    const format = (event.target as HTMLSelectElement).value as HwpExportFormat;
    this.exportFormat = format;
    this.passwordError = "none";
    this.exportErrorMessage = "";
    if (!isHwpEncryptionSupportedFormat(format)) {
      this.clearPasswords();
    }
  }

  private readValidatedPassword(
    format: HwpExportFormat,
  ): { ok: true; password?: string } | { ok: false } {
    const pw = this.passwordInput?.value ?? "";
    const confirm = this.confirmPasswordInput?.value ?? "";
    const hasAny = pw.length > 0 || confirm.length > 0;
    if (!isHwpEncryptionSupportedFormat(format)) {
      if (hasAny) {
        this.exportFormat = format;
        this.clearPasswords();
        this.passwordError = "unsupported-hml";
        return { ok: false };
      }
      return { ok: true };
    }
    if (hasAny && pw !== confirm) {
      this.passwordError = "mismatch";
      return { ok: false };
    }
    return pw.length > 0 ? { ok: true, password: pw } : { ok: true };
  }

  private emitExport(format: HwpExportFormat): void {
    const checked = this.readValidatedPassword(format);
    if (!checked.ok) {
      this.encryptionStatus = "idle";
      this.exportErrorMessage = "";
      return;
    }
    this.exportFormat = format;
    this.resetExportNotices();
    this.pendingExport = ++this.nextRequestId;
    if (this.dirty) {
      this.unsavedWarning = true;
    }
    const detail: HwpExportEventDetail = {
      requestId: this.pendingExport,
      format,
      password: checked.password,
      includeReport: true,
      hasUnappliedChanges: this.dirty,
    };
    this.clearPasswords();
    dispatchLocalDetail<HwpExportEventDetail>(this, "hwp-export", detail);
  }

  private emitPdfExport(): void {
    this.clearPasswords();
    this.resetExportNotices();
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
      </div>
    `;
  }

  private renderExportBar(ui: ReturnType<typeof getMessages>["ui"]) {
    const encryptionSupported = isHwpEncryptionSupportedFormat(this.exportFormat);
    const mismatch = this.passwordError === "mismatch";
    const formatLabel = ui.hwpExportFormatLabel ?? "Export format";
    const passwordLabel = ui.hwpPasswordPlaceholder ?? "Password";
    const confirmLabel = ui.hwpPasswordConfirmPlaceholder ?? "Confirm password";
    return html`
      <div class="export-bar" role="group" aria-label=${formatLabel}>
        <label class="format-label">
          <span>${formatLabel}</span>
          ${renderStyledSelect({
            displayLabel: this.exportFormat.toUpperCase(),
            value: this.exportFormat,
            name: "exportFormat",
            ariaLabel: formatLabel,
            wrapClass: "editor-select-wrap",
            options: (["hwp", "hwpx", "hml"] as const).map((v) => ({
              value: v,
              label: v.toUpperCase(),
            })),
            onChange: this.handleFormatChange,
          })}
        </label>
        <input
          type="password"
          name="exportPassword"
          autocomplete="new-password"
          aria-label=${passwordLabel}
          placeholder=${passwordLabel}
          ?disabled=${!encryptionSupported}
          aria-invalid=${mismatch ? "true" : "false"}
          @input=${() => {
            if (this.passwordError === "mismatch") this.passwordError = "none";
          }}
        />
        <input
          type="password"
          name="confirmExportPassword"
          autocomplete="new-password"
          aria-label=${confirmLabel}
          placeholder=${confirmLabel}
          ?disabled=${!encryptionSupported}
          aria-invalid=${mismatch ? "true" : "false"}
          @input=${() => {
            if (this.passwordError === "mismatch") this.passwordError = "none";
          }}
        />
        <button type="button" @click=${() => this.emitExport("hwp")}>${ui.hwpExportHwp ?? "HWP"}</button>
        <button type="button" @click=${() => this.emitExport("hwpx")}>${ui.hwpExportHwpx ?? "HWPX"}</button>
        <button type="button" @click=${() => this.emitExport("hml")}>${ui.hwpExportHml ?? "HML"}</button>
        <button type="button" @click=${() => this.emitPdfExport()}>${ui.hwpExportPdf ?? "PDF"}</button>
      </div>
    `;
  }

  private renderEncryptionNotices(ui: ReturnType<typeof getMessages>["ui"]) {
    const hmlUnsupported = !isHwpEncryptionSupportedFormat(this.exportFormat);
    const notices = [];
    if (this.passwordError === "unsupported-hml") {
      notices.push(
        html`<div class="encryption-notice error-banner" role="alert">${ui.hwpPasswordUnsupportedHml}</div>`,
      );
    } else if (hmlUnsupported) {
      notices.push(
        html`<div class="encryption-notice" role="note">${ui.hwpPasswordUnsupportedHml}</div>`,
      );
    }
    if (this.passwordError === "mismatch") {
      notices.push(
        html`<div class="banner error-banner" role="alert">${ui.hwpPasswordMismatchError}</div>`,
      );
    }
    if (this.exportErrorMessage) {
      notices.push(
        html`<div class="banner error-banner" role="alert">${this.exportErrorMessage}</div>`,
      );
    }
    if (this.encryptionStatus === "encrypted") {
      notices.push(
        html`<div class="encryption-status encrypted" role="status">${ui.hwpExportEncryptedNotice}</div>`,
      );
    } else if (this.encryptionStatus === "plaintext") {
      notices.push(
        html`<div class="encryption-status" role="status">${ui.hwpExportPlaintextNotice}</div>`,
      );
    }
    return notices;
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
      ${this.renderExportBar(ui)}
      ${this.renderEncryptionNotices(ui)}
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
