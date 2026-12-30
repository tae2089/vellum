import {
  enMessages,
  graphemes,
  type Pkcs7SignerHook,
  type SignatureFieldType,
  type SignerField,
  type SignerRole,
  type SignerWorkflowController,
  type SignerWorkflowSnapshot,
  type VellumUiMessages,
} from "@vellum-sdk/core";
import { css, html, LitElement, nothing, type TemplateResult } from "lit";
import { touchTargetStyles } from "../styles/touch-target-styles.js";

function formatLocalDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function defaultFieldValue(signer: SignerRole, type: SignatureFieldType): string {
  if (type === "date") {
    return formatLocalDate();
  }
  if (type === "initial") {
    const initials = signer.name
      .trim()
      .split(/\s+/, 3)
      .map((word) => graphemes(word).next().value?.toUpperCase() ?? "")
      .join("");
    return [...graphemes(initials)].slice(0, 3).join("");
  }
  return signer.name;
}

function fieldTypeLabel(messages: VellumUiMessages, type: SignatureFieldType): string {
  if (type === "initial") return messages.signerFieldTypeInitial;
  if (type === "date") return messages.signerFieldTypeDate;
  return messages.signerFieldTypeSignature;
}

function fieldActionLabel(messages: VellumUiMessages, type: SignatureFieldType): string {
  if (type === "initial") return messages.signerFieldActionInitial;
  if (type === "date") return messages.signerFieldActionDate;
  return messages.signerFieldActionSignature;
}

function signerStatusLabel(messages: VellumUiMessages, status: "done" | "active" | "waiting") {
  if (status === "done") return messages.signerStatusCompleted;
  if (status === "active") return messages.signerStatusActive;
  return messages.signerStatusWaiting;
}

/**
 * Multi-signer workflow panel.
 *
 * Event targeting contract (#1227): `vellum-signer-field-complete` and
 * `vellum-signer-field-error` are emitted ONLY while the initiating controller
 * binding (instance and switch epoch) remains active on this panel. Switching
 * `controller` clears pending button state and error banners, ignores stale
 * async completions/cancellations/failures, and resets cleanly when a previous
 * controller is reattached.
 */
export class VellumSignerWorkflowPanelElement extends LitElement {
  static properties = {
    controller: { attribute: false },
    pkcs7Hook: { attribute: false },
    documentBytes: { attribute: false },
    getDocumentBytes: { attribute: false },
    messages: { attribute: false },
    snapshot: { state: true },
    pendingFieldIds: { state: true },
    errorMessage: { state: true },
  };

  static styles = [
    css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
      color: var(--vellum-tool-text, #0f172a);
    }
    .panel {
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 10px;
      background: var(--vellum-tool-surface, #ffffff);
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 14px;
      font-weight: 600;
    }
    .progress {
      font-size: 12px;
      color: var(--vellum-tool-muted, #475569);
    }
    .error-banner {
      font-size: 12px;
      color: var(--vellum-tool-err-text, #b91c1c);
      background: var(--vellum-tool-err-bg, #fef2f2);
      border: 1px solid var(--vellum-tool-err-border, #fecaca);
      border-radius: 6px;
      padding: 8px 10px;
    }
    .signer-card {
      border: 1px solid var(--vellum-tool-divider, #e2e8f0);
      border-radius: 8px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .signer-card[data-status="active"] {
      border-color: var(--vellum-accent, #0e6b52);
      background: var(--vellum-tool-info-bg, var(--vellum-accent-soft, #dcefe7));
    }
    .signer-card[data-status="done"] {
      border-color: #16a34a;
      background: var(--vellum-tool-ok-bg, #f0fdf4);
    }
    .signer-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 13px;
      font-weight: 600;
    }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--vellum-tool-chip, #e2e8f0);
      color: var(--vellum-tool-muted, #334155);
    }
    .badge.active {
      background: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
    }
    .badge.done {
      background: #16a34a;
      color: #ffffff;
    }
    .field-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 12px;
      padding: 6px 8px;
      border-radius: 6px;
      background: var(--vellum-tool-surface, #ffffff);
      border: 1px solid var(--vellum-tool-divider, #e2e8f0);
    }
    button.sign-btn {
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid var(--vellum-accent, #0e6b52);
      background: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
      font-size: 12px;
      cursor: pointer;
    }
    button.sign-btn:disabled {
      border-color: var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f1f5f9);
      color: #94a3b8;
      cursor: not-allowed;
    }
  `,
    touchTargetStyles,
  ];

  private _controller: SignerWorkflowController | null = null;
  private controllerEpoch = 0;
  private unsubscribe: (() => void) | null = null;
  pkcs7Hook?: Pkcs7SignerHook;
  documentBytes?: Uint8Array;
  getDocumentBytes?: () => Promise<Uint8Array> | Uint8Array;
  messages: VellumUiMessages = enMessages.ui;
  snapshot: SignerWorkflowSnapshot | null = null;
  pendingFieldIds: string[] = [];
  errorMessage: string | null = null;

  get controller(): SignerWorkflowController | null {
    return this._controller;
  }

  set controller(next: SignerWorkflowController | null) {
    if (this._controller === next) {
      if (this._controller && !this.unsubscribe && this.isConnected) {
        this.subscribeToController();
      }
      return;
    }
    this.controllerEpoch += 1;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this._controller = next;
    this.pendingFieldIds = [];
    this.errorMessage = null;
    this.subscribeToController();
  }

  private subscribeToController(): void {
    if (!this._controller) {
      this.snapshot = null;
      return;
    }
    this.snapshot = this._controller.getSnapshot();
    this.unsubscribe = this._controller.subscribe((snap) => {
      this.snapshot = snap;
    });
  }

  connectedCallback(): void {
    super.connectedCallback();
    // Re-subscribe when reparented in the DOM (#250).
    if (this._controller && !this.unsubscribe) {
      this.subscribeToController();
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  async completeField(signer: SignerRole, field: SignerField): Promise<void> {
    const targetController = this._controller;
    if (!targetController || this.pendingFieldIds.includes(field.id)) {
      return;
    }
    const epoch = this.controllerEpoch;
    const isCurrent = () => epoch === this.controllerEpoch && this._controller === targetController;
    const pkcs7Hook = this.pkcs7Hook;
    const getDocumentBytes = this.getDocumentBytes;
    const documentBytes = this.documentBytes;
    this.errorMessage = null;
    this.pendingFieldIds = [...this.pendingFieldIds, field.id];
    try {
      const value = defaultFieldValue(signer, field.type);
      const docBytes = getDocumentBytes ? await getDocumentBytes() : documentBytes;
      if (!isCurrent()) return;
      const updated = await targetController.completeField(field.id, value, {
        pkcs7Hook,
        documentBytes: docBytes,
      });
      if (!isCurrent()) return;
      this.dispatchEvent(
        new CustomEvent<SignerField>("vellum-signer-field-complete", {
          detail: updated,
          bubbles: true,
          composed: true,
        }),
      );
    } catch (err) {
      if (!isCurrent()) return;
      const message = err instanceof Error ? err.message : String(err);
      this.errorMessage = message;
      this.dispatchEvent(
        new CustomEvent<{ fieldId: string; message: string }>("vellum-signer-field-error", {
          detail: { fieldId: field.id, message },
          bubbles: true,
          composed: true,
        }),
      );
    } finally {
      if (isCurrent()) {
        this.pendingFieldIds = this.pendingFieldIds.filter((id) => id !== field.id);
      }
    }
  }

  private renderField(signer: SignerRole, field: SignerField, canAct: boolean): TemplateResult {
    const m = this.messages;
    const done = Boolean(field.signedAt);
    const pending = this.pendingFieldIds.includes(field.id);
    const pageLabel = m.signerFieldPage.replace("{page}", String(field.pageIndex + 1));
    return html`
      <div class="field-row" data-field-id=${field.id} data-field-type=${field.type}>
        <span>
          <strong>${fieldTypeLabel(m, field.type)}</strong>
          ${field.label ? ` · ${field.label}` : ""}
          (${pageLabel})
        </span>
        ${
          done
            ? html`<span class="badge done">${field.value ?? m.signerFieldSigned}</span>`
            : html`
              <button
                type="button"
                class="sign-btn"
                data-action="complete-field"
                ?disabled=${!canAct || pending}
                @click=${() => void this.completeField(signer, field)}
              >
                ${pending ? m.signerFieldSigning : fieldActionLabel(m, field.type)}
              </button>
            `
        }
      </div>
    `;
  }

  protected render(): TemplateResult {
    const m = this.messages;
    const snap = this.snapshot;
    if (!snap) {
      return html`<div class="panel">${m.noSignerWorkflow}</div>`;
    }
    const modeLabel = snap.sequential ? m.signerWorkflowSequential : m.signerWorkflowParallel;
    const title = m.signerWorkflowTitle.replace("{mode}", modeLabel);
    const progress = m.signerWorkflowProgress
      .replace("{completed}", String(snap.completedCount))
      .replace("{required}", String(snap.requiredCount));
    return html`
      <section class="panel" aria-label=${m.signerWorkflowAriaLabel}>
        <div class="header">
          <span>${title}</span>
          <span class="progress" data-testid="signer-progress">${progress}</span>
        </div>
        ${
          this.errorMessage
            ? html`<div class="error-banner" role="alert" data-testid="signer-error">${this.errorMessage}</div>`
            : nothing
        }
        ${snap.signers.map((signer) => {
          const fields = snap.fields.filter((f) => f.signerId === signer.id);
          const requiredDone = fields.filter((f) => f.required).every((f) => Boolean(f.signedAt));
          const hasUnsignedOptional = fields.some((f) => !f.required && !f.signedAt);
          const allDone = this.controller
            ? this.controller.isSignerCompleted(signer.id)
            : fields.length > 0 && fields.every((f) => Boolean(f.signedAt));
          const isActive = snap.activeSignerId === signer.id;
          const canAct = !snap.sequential || isActive;
          const canSkipOptional = Boolean(
            this.controller && canAct && !allDone && requiredDone && hasUnsignedOptional,
          );
          const status = allDone ? "done" : isActive ? "active" : "waiting";
          return html`
            <div class="signer-card" data-signer-id=${signer.id} data-status=${status}>
              <div class="signer-row">
                <span>#${signer.order} ${signer.name}</span>
                <span class="badge ${status}">${signerStatusLabel(m, status)}</span>
              </div>
              ${fields.map((field) => this.renderField(signer, field, canAct))}
              ${
                canSkipOptional
                  ? html`
                      <button
                        type="button"
                        class="sign-btn skip-optional-btn"
                        data-action="skip-optional"
                        @click=${() => this.controller?.skipOptionalFields(signer.id)}
                      >
                        ${m.signerSkipOptional}
                      </button>
                    `
                  : nothing
              }
            </div>
          `;
        })}
      </section>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-signer-workflow-panel")) {
  customElements.define("vellum-signer-workflow-panel", VellumSignerWorkflowPanelElement);
}
