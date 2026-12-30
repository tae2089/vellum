import {
  getMessages,
  type PdfEncryptionAlgorithm,
  type PdfEncryptionOptions,
  type RedactionRemovedSecurityInfo,
  type VellumLocale,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { focusedElement, trapFocusInContainer } from "../controllers/a11y-controller.js";
import { dispatchLocalDetail } from "../controllers/local-detail.js";
import { encryptionDialogStyles } from "../styles/encryption-dialog-styles.js";
import { styledSelectStyles } from "../styles/styled-select-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import { renderStyledSelect } from "./styled-select.js";

type PasswordValidationKey = "passwordTooShortError" | "passwordMismatchError";

export class VellumEncryptionDialogElement extends LitElement {
  static properties = {
    open: { type: Boolean, reflect: true },
    returnFocus: { attribute: false },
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
    initialEncryption: { attribute: false },
  };

  static styles = [encryptionDialogStyles, styledSelectStyles, touchTargetStyles];

  open = true;
  returnFocus: HTMLElement | null = null;
  private opener: HTMLElement | null = null;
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
  basePermissionFlags: number | undefined = undefined;
  private _initialEncryption: RedactionRemovedSecurityInfo | null = null;

  get initialEncryption(): RedactionRemovedSecurityInfo | null {
    return this._initialEncryption;
  }

  set initialEncryption(info: RedactionRemovedSecurityInfo | null) {
    this._initialEncryption = info;
    if (info) this.applyInitialEncryption(info);
  }

  /** Pre-populates algorithm, visible checkboxes, and hidden `/P` bits (#3977). */
  applyInitialEncryption(info: RedactionRemovedSecurityInfo): void {
    this.algorithm = info.algorithm;
    this.allowPrint = info.permissions.print !== false;
    this.allowCopy = info.permissions.copy !== false;
    this.allowModify = info.permissions.modify === true;
    this.allowAnnotate = info.permissions.annotate === true;
    this.basePermissionFlags = info.permissionFlags;
  }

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
    // Also clear native inputs if input and submission happen in the same Lit update.
    for (const input of this.shadowRoot?.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    ) ?? []) {
      input.value = "";
    }
  }

  protected override updated(changed: Map<PropertyKey, unknown>): void {
    if (!changed.has("open")) return;
    if (!this.open) {
      this.opener = null;
      this.clearPasswords();
      return;
    }
    if (!this.isConnected) return;
    const active = focusedElement(this);
    this.opener = this.returnFocus ?? (active instanceof HTMLElement ? active : null);
    this.renderRoot.querySelector<HTMLInputElement>('input[name="userPassword"]')?.focus();
  }

  override disconnectedCallback(): void {
    this.opener = null;
    this.clearPasswords();
    super.disconnectedCallback();
  }

  private cancel(): void {
    if (!this.open) return;
    const opener = this.returnFocus ?? this.opener;
    this.open = false;
    this.clearPasswords();
    this.dispatchEvent(new CustomEvent("vellum-encrypt-cancel", { bubbles: true, composed: true }));
    if (opener?.isConnected) opener.focus();
  }

  private handleKeyDown(event: KeyboardEvent): void {
    // The viewer also listens for Escape, Delete and other shortcuts on window.
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.key === "Enter" && event.repeat) event.preventDefault();
    trapFocusInContainer(this.renderRoot, event, () => this.cancel());
  }

  private clearInputError(): void {
    if (typeof this.validation === "string") this.validation = null;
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
      ...(this.basePermissionFlags !== undefined
        ? { rawPermissionFlags: this.basePermissionFlags }
        : {}),
    };
  }

  private handleSubmit(event: Event): void {
    event.preventDefault();
    if (!this.open) return;
    this.validation = this.passwordValidationKey();
    if (this.validation) {
      if (this.isConnected) {
        void this.updateComplete.then(() => {
          if (this.open && this.isConnected) {
            this.renderRoot.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus();
          }
        });
      }
      return;
    }
    const detail = this.getOptions();
    this.clearPasswords();
    dispatchLocalDetail(this, "vellum-encrypt-save", detail);
  }

  protected render(): TemplateResult {
    if (!this.open) {
      return html``;
    }
    const ui = this.messages ?? getMessages(this.locale).ui;
    const validationError = this.validationError;
    const userInvalid = this.validation === "passwordTooShortError";
    const confirmInvalid = this.validation === "passwordMismatchError";
    return html`
      <section role="dialog" aria-labelledby="encrypt-title" aria-describedby="encrypt-hint">
        <form class="card" @keydown=${this.handleKeyDown} @submit=${this.handleSubmit} aria-label=${ui.encryptFormLabel}>
          <h3 id="encrypt-title">${ui.encryptTitle}</h3>
          <p class="hint" id="encrypt-hint">${ui.a11yDialogEscapeHint}</p>
          <label class="field">
            <span>${ui.encryptionAlgorithm}</span>
            ${renderStyledSelect({
              displayLabel:
                (
                  {
                    "aes-256": ui.algAes256,
                    "aes-128": ui.algAes128,
                    "rc4-128": ui.algRc4128,
                  } as Record<string, string>
                )[this.algorithm] ?? ui.algAes256,
              value: this.algorithm,
              name: "algorithm",
              ariaLabel: ui.encryptionAlgorithm,
              wrapClass: "dialog-select-wrap",
              options: [
                { value: "aes-256", label: ui.algAes256 },
                { value: "aes-128", label: ui.algAes128 },
                { value: "rc4-128", label: ui.algRc4128 },
              ],
              onChange: (e: Event) => {
                this.algorithm = (e.target as HTMLSelectElement).value as PdfEncryptionAlgorithm;
              },
            })}
          </label>
          <label class="field">
            <span>${ui.userPasswordLabel}</span>
            <input
              type="password"
              name="userPassword"
              aria-invalid=${userInvalid ? "true" : nothing}
              aria-describedby=${userInvalid ? "encrypt-error" : nothing}
              autocomplete="new-password"
              .value=${this.userPassword}
              @input=${(e: Event) => {
                this.userPassword = (e.target as HTMLInputElement).value;
                this.clearInputError();
              }}
            />
          </label>
          <label class="field">
            <span>${ui.confirmPasswordLabel}</span>
            <input
              type="password"
              name="confirmUserPassword"
              aria-invalid=${confirmInvalid ? "true" : nothing}
              aria-describedby=${confirmInvalid ? "encrypt-error" : nothing}
              autocomplete="new-password"
              .value=${this.confirmUserPassword}
              @input=${(e: Event) => {
                this.confirmUserPassword = (e.target as HTMLInputElement).value;
                if (this.validation === "passwordMismatchError") this.clearInputError();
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
              ? html`<div role="alert" id="encrypt-error">${validationError}</div>`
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
            <button type="button" @click=${this.cancel}>${ui.cancel}</button>
            <button type="submit" class="primary">${ui.encryptSave}</button>
          </div>
        </form>
      </section>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-encryption-dialog")) {
  customElements.define("vellum-encryption-dialog", VellumEncryptionDialogElement);
}
