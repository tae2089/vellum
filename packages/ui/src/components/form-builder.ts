import {
  enMessages,
  FormBuilderController,
  type FormBuilderFieldType,
  type FormFieldDraft,
  type VellumUiMessages,
  type XfaFieldItem,
} from "@vellum/core";
import { html, LitElement, nothing, type TemplateResult } from "lit";
import { formBuilderStyles } from "../styles/form-builder-styles.js";

const FIELD_TYPES: readonly FormBuilderFieldType[] = [
  "text",
  "checkbox",
  "radio",
  "select",
  "signature",
];

export class VellumFormBuilderElement extends LitElement {
  static properties = {
    selectedId: { state: true },
    drafts: { state: true },
    pageIndex: { type: Number },
    xfaFields: { attribute: false },
    messages: { attribute: false },
  };

  static styles = formBuilderStyles;

  readonly controller = new FormBuilderController();
  pageIndex = 0;
  selectedId: string | null = null;
  drafts: FormFieldDraft[] = [];
  xfaFields: XfaFieldItem[] = [];
  messages: VellumUiMessages = enMessages.ui;
  private nextSeq = 1;
  private unsubscribe: (() => void) | null = null;

  private ensureSubscribed(): void {
    if (this.unsubscribe) return;
    this.drafts = this.controller.listFields();
    this.unsubscribe = this.controller.subscribe((list) => {
      this.drafts = list;
      this.dispatchEvent(
        new CustomEvent<FormFieldDraft[]>("vellum-form-builder-change", {
          detail: list,
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  constructor() {
    super();
    this.ensureSubscribed();
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.ensureSubscribed();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  addFieldOfType(type: FormBuilderFieldType): FormFieldDraft {
    const existing = this.controller.listFields();
    const existingIds = new Set(existing.map((f) => f.id));
    let maxSeq = 0;
    for (const f of existing) {
      const m = /^field-(\d+)$/.exec(f.id);
      if (m?.[1]) maxSeq = Math.max(maxSeq, Number.parseInt(m[1], 10));
    }
    let seq = Math.max(this.nextSeq, maxSeq + 1);
    while (existingIds.has(`field-${seq}`)) seq += 1;
    this.nextSeq = seq + 1;
    const draft = this.controller.addField({
      id: `field-${seq}`,
      pageIndex: this.pageIndex,
      type,
      name: `${type}_${seq}`,
      rect: {
        left: 0.1,
        top: Math.min(0.85, 0.1 + existing.length * 0.08),
        width: 0.3,
        height: 0.05,
      },
      ...(type === "select" ? { options: ["Option 1", "Option 2"] } : {}),
    });
    this.selectedId = draft.id;
    return draft;
  }

  private renderXfaReadOnly(): TemplateResult {
    return html`
      <div class="panel" data-mode="xfa-readonly">
        <div class="xfa-banner" role="note">${this.messages.xfaReadOnlyNotice}</div>
        ${this.xfaFields.map(
          (f) => html`
            <div class="xfa-row" data-xfa-field=${f.name}>
              <span><strong>${f.caption}</strong> (${f.type})</span>
              <span>${f.value || "—"}</span>
            </div>
          `,
        )}
      </div>
    `;
  }

  private renderSelectedEditor(selected: FormFieldDraft): TemplateResult {
    return html`
      <div class="props" data-editing-field=${selected.id}>
        <label>
          <span>${this.messages.fieldName}</span>
          <input
            type="text"
            .value=${selected.name}
            @input=${(e: Event) =>
              this.controller.updateField(selected.id, {
                name: (e.target as HTMLInputElement).value,
              })}
          />
        </label>
        <label>
          <span>${this.messages.fieldValue}</span>
          <input
            type="text"
            .value=${selected.defaultValue ?? ""}
            @input=${(e: Event) =>
              this.controller.updateField(selected.id, {
                defaultValue: (e.target as HTMLInputElement).value,
              })}
          />
        </label>
        ${
          selected.type === "select"
            ? html`
                <label>
                  <span>${this.messages.fieldOptions}</span>
                  <input
                    type="text"
                    .value=${(selected.options ?? []).join(", ")}
                    @input=${(e: Event) => {
                      const opts = (e.target as HTMLInputElement).value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      this.controller.updateField(selected.id, { options: opts });
                    }}
                  />
                </label>
              `
            : nothing
        }
        <div class="coords">
          <label>
            <span>X</span>
            <input
              type="number"
              step="0.01"
              min="0"
              max="1"
              .value=${String(selected.rect.left)}
              @change=${(e: Event) => {
                const input = e.target as HTMLInputElement;
                const next = this.controller.moveField(
                  selected.id,
                  Number(input.value),
                  selected.rect.top,
                );
                if (next) input.value = String(next.rect.left);
              }}
            />
          </label>
          <label>
            <span>Y</span>
            <input
              type="number"
              step="0.01"
              min="0"
              max="1"
              .value=${String(selected.rect.top)}
              @change=${(e: Event) => {
                const input = e.target as HTMLInputElement;
                const next = this.controller.moveField(
                  selected.id,
                  selected.rect.left,
                  Number(input.value),
                );
                if (next) input.value = String(next.rect.top);
              }}
            />
          </label>
          <label>
            <span>W</span>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max="1"
              .value=${String(selected.rect.width)}
              @change=${(e: Event) => {
                const input = e.target as HTMLInputElement;
                const next = this.controller.resizeField(
                  selected.id,
                  Number(input.value),
                  selected.rect.height,
                );
                if (next) input.value = String(next.rect.width);
              }}
            />
          </label>
          <label>
            <span>H</span>
            <input
              type="number"
              step="0.01"
              min="0.01"
              max="1"
              .value=${String(selected.rect.height)}
              @change=${(e: Event) => {
                const input = e.target as HTMLInputElement;
                const next = this.controller.resizeField(
                  selected.id,
                  selected.rect.width,
                  Number(input.value),
                );
                if (next) input.value = String(next.rect.height);
              }}
            />
          </label>
        </div>
        <div class="flags">
          <label>
            <input
              type="checkbox"
              .checked=${Boolean(selected.required)}
              @change=${(e: Event) =>
                this.controller.updateField(selected.id, {
                  required: (e.target as HTMLInputElement).checked,
                })}
            />
            ${this.messages.fieldRequired}
          </label>
          <label>
            <input
              type="checkbox"
              .checked=${Boolean(selected.readOnly)}
              @change=${(e: Event) =>
                this.controller.updateField(selected.id, {
                  readOnly: (e.target as HTMLInputElement).checked,
                })}
            />
            ${this.messages.fieldReadOnly}
          </label>
          <button
            type="button"
            class="danger"
            data-action="delete-field"
            @click=${() => {
              this.controller.removeField(selected.id);
              this.selectedId = null;
            }}
          >
            ${this.messages.deleteField}
          </button>
        </div>
      </div>
    `;
  }

  protected render(): TemplateResult {
    if (this.xfaFields.length > 0) {
      return this.renderXfaReadOnly();
    }
    const selected = this.drafts.find((d) => d.id === this.selectedId) ?? null;
    return html`
      <div class="panel" data-mode="acroform-builder">
        <h4>${this.messages.formBuilderTitle}</h4>
        <div class="palette">
          ${FIELD_TYPES.map(
            (type) => html`
              <button
                type="button"
                data-add-field=${type}
                @click=${() => this.addFieldOfType(type)}
              >
                + ${type}
              </button>
            `,
          )}
        </div>
        <div class="list">
          ${this.drafts.map(
            (field) => html`
              <div
                class="list-item"
                data-field-id=${field.id}
                data-selected=${field.id === this.selectedId ? "true" : "false"}
                @click=${() => {
                  this.selectedId = field.id;
                }}
              >
                <span><strong>${field.name}</strong> · ${field.type}</span>
                <span>p.${field.pageIndex + 1}</span>
              </div>
            `,
          )}
        </div>
        ${selected ? this.renderSelectedEditor(selected) : nothing}
      </div>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-form-builder")) {
  customElements.define("vellum-form-builder", VellumFormBuilderElement);
}
