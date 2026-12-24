import type {
  Pkcs7SignerHook,
  SignatureFieldType,
  SignerField,
  SignerRole,
  SignerWorkflowController,
  SignerWorkflowSnapshot,
} from "@vellum/core";
import { css, html, LitElement, type TemplateResult } from "lit";

function defaultFieldValue(signer: SignerRole, type: SignatureFieldType): string {
  if (type === "date") {
    return new Date().toISOString().slice(0, 10);
  }
  if (type === "initial") {
    return signer.name
      .split(/\s+/)
      .filter(Boolean)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("")
      .slice(0, 3);
  }
  return signer.name;
}

export class VellumSignerWorkflowPanelElement extends LitElement {
  static properties = {
    controller: { attribute: false },
    pkcs7Hook: { attribute: false },
    snapshot: { state: true },
  };

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
      color: #0f172a;
    }
    .panel {
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      background: #ffffff;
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
      color: #475569;
    }
    .signer-card {
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .signer-card[data-status="active"] {
      border-color: #2563eb;
      background: #eff6ff;
    }
    .signer-card[data-status="done"] {
      border-color: #16a34a;
      background: #f0fdf4;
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
      background: #e2e8f0;
      color: #334155;
    }
    .badge.active {
      background: #2563eb;
      color: #ffffff;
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
      background: #ffffff;
      border: 1px solid #e2e8f0;
    }
    button.sign-btn {
      padding: 4px 10px;
      border-radius: 6px;
      border: 1px solid #2563eb;
      background: #2563eb;
      color: #ffffff;
      font-size: 12px;
      cursor: pointer;
    }
    button.sign-btn:disabled {
      border-color: #cbd5e1;
      background: #f1f5f9;
      color: #94a3b8;
      cursor: not-allowed;
    }
  `;

  private _controller: SignerWorkflowController | null = null;
  private unsubscribe: (() => void) | null = null;
  pkcs7Hook?: Pkcs7SignerHook;
  snapshot: SignerWorkflowSnapshot | null = null;

  get controller(): SignerWorkflowController | null {
    return this._controller;
  }

  set controller(next: SignerWorkflowController | null) {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this._controller = next;
    if (next) {
      this.snapshot = next.getSnapshot();
      this.unsubscribe = next.subscribe((snap) => {
        this.snapshot = snap;
      });
    } else {
      this.snapshot = null;
    }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  async completeField(signer: SignerRole, field: SignerField): Promise<void> {
    if (!this._controller) {
      return;
    }
    const value = defaultFieldValue(signer, field.type);
    const updated = await this._controller.completeField(field.id, value, {
      pkcs7Hook: this.pkcs7Hook,
    });
    this.dispatchEvent(
      new CustomEvent<SignerField>("vellum-signer-field-complete", {
        detail: updated,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private renderField(signer: SignerRole, field: SignerField, canAct: boolean): TemplateResult {
    const done = Boolean(field.signedAt);
    return html`
      <div class="field-row" data-field-id=${field.id} data-field-type=${field.type}>
        <span>
          <strong>${field.type.toUpperCase()}</strong>
          ${field.label ? ` · ${field.label}` : ""}
          (p.${field.pageIndex + 1})
        </span>
        ${
          done
            ? html`<span class="badge done">${field.value ?? "Signed"}</span>`
            : html`
              <button
                type="button"
                class="sign-btn"
                data-action="complete-field"
                ?disabled=${!canAct}
                @click=${() => void this.completeField(signer, field)}
              >
                Sign ${field.type}
              </button>
            `
        }
      </div>
    `;
  }

  protected render(): TemplateResult {
    const snap = this.snapshot;
    if (!snap) {
      return html`<div class="panel">No signing workflow configured.</div>`;
    }
    return html`
      <section class="panel" aria-label="Multi-Signer Workflow">
        <div class="header">
          <span>Signing Workflow (${snap.sequential ? "Sequential" : "Parallel"})</span>
          <span class="progress" data-testid="signer-progress">
            ${snap.completedCount}/${snap.requiredCount} completed
          </span>
        </div>
        ${snap.signers.map((signer) => {
          const fields = snap.fields.filter((f) => f.signerId === signer.id);
          const allDone = fields.filter((f) => f.required).every((f) => Boolean(f.signedAt));
          const isActive = snap.activeSignerId === signer.id;
          const canAct = !snap.sequential || isActive;
          const status = allDone ? "done" : isActive ? "active" : "waiting";
          return html`
            <div class="signer-card" data-signer-id=${signer.id} data-status=${status}>
              <div class="signer-row">
                <span>#${signer.order} ${signer.name}</span>
                <span class="badge ${status}">
                  ${status === "done" ? "Completed" : status === "active" ? "Your Turn" : "Waiting"}
                </span>
              </div>
              ${fields.map((field) => this.renderField(signer, field, canAct))}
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
