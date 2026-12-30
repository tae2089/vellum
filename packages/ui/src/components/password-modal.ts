import type { VellumUiMessages } from "@vellum-sdk/core";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { trapFocusInContainer } from "../controllers/a11y-controller.js";
import { dispatchLocalDetail } from "../controllers/local-detail.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";

@customElement("vellum-password-modal")
export class VellumPasswordModalElement extends LitElement {
  static styles = [
    css`
    :host {
      display: block;
      position: fixed;
      inset: 0;
      z-index: 1000;
    }

    .password-backdrop {
      position: fixed;
      inset: 0 0 var(--vellum-keyboard-cover, 0px);
      z-index: 1000;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(14, 24, 20, 0.48);
    }

    .password-dialog {
      width: 380px;
      max-width: calc(100vw - 32px);
      padding: 20px;
      border-radius: 12px;
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
      box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
      display: flex;
      flex-direction: column;
      gap: 12px;
      font-family: inherit;
    }

    .password-title {
      margin: 0;
      font-size: calc(var(--vellum-text-lg, 14px) * 1.3);
      font-weight: 600;
    }

    .password-hint {
      margin: 0;
      font-size: var(--vellum-text-md, 13px);
      color: var(--vellum-text-muted, #586760);
      line-height: 1.4;
    }

    .password-input {
      height: calc(var(--vellum-control-md, 36px) + 6px);
      padding: 0 var(--vellum-space-3, 12px);
      border-radius: 6px;
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
      font-size: 13px;
    }

    .password-error {
      margin: 0;
      font-size: var(--vellum-text-md, 13px);
      color: var(--vellum-danger, #b3372f);
    }

    .password-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    button {
      height: var(--vellum-control-md, 36px);
      padding: 0 var(--vellum-space-3, 12px);
      border-radius: var(--vellum-radius-md, 8px);
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
      font-size: var(--vellum-text-md, 13px);
      cursor: pointer;
    }

    button.primary {
      border-color: var(--vellum-accent, #0e6b52);
      background: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
      font-weight: 600;
    }
  `,
    touchTargetStyles,
  ];

  @property({ type: Object }) messages!: VellumUiMessages;
  @property({ type: String }) errorMessage = "";
  @state() private password = "";
  private previousFocus: HTMLElement | null = null;

  protected firstUpdated(): void {
    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.renderRoot.querySelector<HTMLInputElement>(".password-input")?.focus();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.password = "";
    this.clearInput();
    this.previousFocus?.focus?.();
  }

  // Lit may not render between typing and submitting or removing the dialog.
  private clearInput(): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>(".password-input");
    if (input) input.value = "";
  }

  private submit(): void {
    const password = this.password;
    this.password = "";
    this.clearInput();
    dispatchLocalDetail(this, "password-submit", { password });
  }

  private cancel(): void {
    this.password = "";
    this.clearInput();
    this.dispatchEvent(new CustomEvent("password-cancel", { bubbles: true, composed: true }));
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || event.keyCode === 229) return;
    // Focus trap and Escape handling live solely on `.password-dialog` to avoid double handling (#490).
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      this.submit();
    }
  }

  render() {
    return html`
      <div class="password-backdrop">
        <div
          class="password-dialog"
          role="dialog"
          aria-modal="true"
          aria-label=${this.messages.passwordRequired}
          aria-description=${this.messages.a11yDialogEscapeHint}
          @keydown=${(e: KeyboardEvent) => {
            if (e.isComposing || e.keyCode === 229) return;
            trapFocusInContainer(this.renderRoot, e, () => this.cancel());
          }}
        >
          <h2 class="password-title">${this.messages.passwordRequired}</h2>
          <p class="password-hint">${this.messages.passwordPrompt}</p>
          <input
            class="password-input"
            type="password"
            .value=${this.password}
            placeholder=${this.messages.passwordPlaceholder}
            aria-label=${this.messages.passwordPlaceholder}
            @input=${(e: Event) => {
              this.password = (e.target as HTMLInputElement).value;
            }}
            @keydown=${(e: KeyboardEvent) => this.handleKeyDown(e)}
          />
          ${
            this.errorMessage
              ? html`<p class="password-error" role="alert">${this.errorMessage}</p>`
              : nothing
          }
          <div class="password-actions">
            <button data-pwd-action="cancel" @click=${() => this.cancel()}>
              ${this.messages.cancel}
            </button>
            <button class="primary" data-pwd-action="submit" @click=${() => this.submit()}>
              ${this.messages.unlock}
            </button>
          </div>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "vellum-password-modal": VellumPasswordModalElement;
  }
}
