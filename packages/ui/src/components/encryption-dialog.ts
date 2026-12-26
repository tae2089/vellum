import {
  getMessages,
  type PdfEncryptionAlgorithm,
  type PdfEncryptionOptions,
  type VellumLocale,
  type VellumUiMessages,
} from "@vellum/core";
import { css, html, LitElement, type TemplateResult } from "lit";

type PasswordValidationKey = "passwordTooShortError" | "passwordMismatchError";

export class VellumEncryptionDialogElement extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    locale: { type: String },
    messages: { attribute: false },
    algorithm: { state: true },
    userPassword: { state: true },
    confirmUserPassword: { state: true },
    ownerPassword: { state: true },
    minPasswordLength: { type: Number },
    validation: { state: true },
    allowPrint: { state: true },
    allowCopy: { state: true },
    allowModify: { state: true },
    allowAnnotate: { state: true },
  };

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .card {
      border: 1px solid #d1d5db;
      border-radius: 10px;
      background: #ffffff;
      color: #111827;
      padding: 16px;
      max-width: 360px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
    }
    h3 {
      margin: 0 0 12px;
      font-size: 15px;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-bottom: 10px;
      font-size: 13px;
    }
    input[type="password"],
    select {
      padding: 6px 8px;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      font-size: 13px;
      background: #ffffff;
    }
    .perms {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 6px;
      margin: 10px 0 14px;
      font-size: 12px;
    }
    label.perm {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }
    button {
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      cursor: pointer;
      font-size: 13px;
    }
    button.primary {
      background: #2563eb;
      border-color: #2563eb;
      color: #ffffff;
    }
  `;

  open = true;
  locale: VellumLocale = "en";
  messages: VellumUiMessages | null = null;
  algorithm: PdfEncryptionAlgorithm = "aes-256";
  userPassword = "";
  confirmUserPassword = "";
  ownerPassword = "";
  minPasswordLength = 4;
  private validation: PasswordValidationKey | { message: string } | null = null;
  allowPrint = true;
  allowCopy = true;
  allowModify = false;
  allowAnnotate = false;

  get validationError(): string {
    if (!this.validation) return "";
    return typeof this.validation === "string"
      ? (this.messages ?? getMessages(this.locale).ui)[this.validation]
      : this.validation.message;
  }

  // Preserve caller-provided messages verbatim when the dialog language changes.
  set validationError(message: string) {
    this.validation = message ? { message } : null;
  }

  clearPasswords(): void {
    this.userPassword = "";
    this.confirmUserPassword = "";
    this.ownerPassword = "";
    this.validation = null;
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    if (changed.has("open") && !this.open) {
      this.clearPasswords();
    }
  }

  private passwordValidationKey(): PasswordValidationKey | null {
    if (this.userPassword.length === 0 || this.userPassword.length < this.minPasswordLength) {
      return "passwordTooShortError";
    }
    if (this.userPassword !== this.confirmUserPassword) {
      return "passwordMismatchError";
    }
    return null;
  }

  validatePasswords(ui: VellumUiMessages): string | null {
    const key = this.passwordValidationKey();
    return key ? ui[key] : null;
  }

  getOptions(): PdfEncryptionOptions {
    return {
      userPassword: this.userPassword,
      ownerPassword: this.ownerPassword || undefined,
      algorithm: this.algorithm,
      permissions: {
        print: this.allowPrint,
        copy: this.allowCopy,
        modify: this.allowModify,
        annotate: this.allowAnnotate,
      },
    };
  }

  private handleSubmit(event: Event): void {
    event.preventDefault();
    this.validation = this.passwordValidationKey();
    if (this.validation) return;
    const detail = this.getOptions();
    this.clearPasswords();
    this.dispatchEvent(
      new CustomEvent<PdfEncryptionOptions>("vellum-encrypt-save", {
        detail,
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected render(): TemplateResult {
    if (!this.open) {
      return html``;
    }
    const ui = this.messages ?? getMessages(this.locale).ui;
    const validationError = this.validationError;
    return html`
      <form class="card" @submit=${this.handleSubmit} aria-label=${ui.encryptFormLabel}>
        <h3>${ui.encryptTitle}</h3>
        <label class="field">
          <span>${ui.encryptionAlgorithm}</span>
          <select
            name="algorithm"
            .value=${this.algorithm}
            @change=${(e: Event) => {
              this.algorithm = (e.target as HTMLSelectElement).value as PdfEncryptionAlgorithm;
            }}
          >
            <option value="aes-256">${ui.algAes256}</option>
            <option value="aes-128">${ui.algAes128}</option>
            <option value="rc4-128">${ui.algRc4128}</option>
          </select>
        </label>
        <label class="field">
          <span>${ui.userPasswordLabel}</span>
          <input
            type="password"
            name="userPassword"
            autocomplete="new-password"
            .value=${this.userPassword}
            @input=${(e: Event) => {
              this.userPassword = (e.target as HTMLInputElement).value;
            }}
          />
        </label>
        <label class="field">
          <span>${ui.confirmPasswordLabel}</span>
          <input
            type="password"
            name="confirmUserPassword"
            autocomplete="new-password"
            .value=${this.confirmUserPassword}
            @input=${(e: Event) => {
              this.confirmUserPassword = (e.target as HTMLInputElement).value;
            }}
          />
        </label>
        <label class="field">
          <span>${ui.ownerPasswordLabel}</span>
          <input
            type="password"
            name="ownerPassword"
            autocomplete="new-password"
            .value=${this.ownerPassword}
            @input=${(e: Event) => {
              this.ownerPassword = (e.target as HTMLInputElement).value;
            }}
          />
        </label>
        ${
          validationError
            ? html`<div role="alert" style="color:#dc2626;font-size:12px;margin-bottom:8px;">${validationError}</div>`
            : html``
        }
        <div class="perms">
          <label class="perm">
            <input
              type="checkbox"
              .checked=${this.allowPrint}
              @change=${(e: Event) => {
                this.allowPrint = (e.target as HTMLInputElement).checked;
              }}
            />
            ${ui.allowPrint}
          </label>
          <label class="perm">
            <input
              type="checkbox"
              .checked=${this.allowCopy}
              @change=${(e: Event) => {
                this.allowCopy = (e.target as HTMLInputElement).checked;
              }}
            />
            ${ui.allowCopy}
          </label>
          <label class="perm">
            <input
              type="checkbox"
              .checked=${this.allowModify}
              @change=${(e: Event) => {
                this.allowModify = (e.target as HTMLInputElement).checked;
              }}
            />
            ${ui.allowModify}
          </label>
          <label class="perm">
            <input
              type="checkbox"
              .checked=${this.allowAnnotate}
              @change=${(e: Event) => {
                this.allowAnnotate = (e.target as HTMLInputElement).checked;
              }}
            />
            ${ui.allowAnnotate}
          </label>
        </div>
        <div class="actions">
          <button type="submit" class="primary">${ui.encryptSave}</button>
        </div>
      </form>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-encryption-dialog")) {
  customElements.define("vellum-encryption-dialog", VellumEncryptionDialogElement);
}
