import {
  enMessages,
  FormBuilderController,
  type FormBuilderFieldType,
  type FormFieldDraft,
  type VellumUiMessages,
  type XfaFieldItem,
} from "@vellum/core";
import { css, html, LitElement, nothing, type TemplateResult } from "lit";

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

  static styles = css`
    :host {
      display: block;
      font-family: system-ui, -apple-system, sans-serif;
      color: #0f172a;
    }
    .panel {
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #ffffff;
      padding: 12px;
    }
    h4 {
      margin: 0 0 8px;
      font-size: 13px;
    }
    .palette {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 10px;
    }
    button {
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      font-size: 12px;
      cursor: pointer;
    }
    button.danger {
      color: #b91c1c;
      border-color: #fecaca;
      background: #fef2f2;
    }
    .list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      margin-bottom: 10px;
    }
    .list-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 6px 8px;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      font-size: 12px;
      cursor: pointer;
    }
    .list-item[data-selected="true"] {
      border-color: #2563eb;
      background: #eff6ff;
    }
    .props {
      display: grid;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid #e2e8f0;
      font-size: 12px;
    }
    .props label {
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .props input[type="text"],
    .props input[type="number"] {
      padding: 5px 7px;
      border: 1px solid #cbd5e1;
      border-radius: 5px;
      font-size: 12px;
    }
    .coords {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
    }
    .flags {
      display: flex;
      gap: 12px;
      align-items: center;
    }
    .flags label {
      flex-direction: row;
      align-items: center;
      gap: 4px;
    }
    .xfa-banner {
      padding: 8px;
      border-radius: 6px;
      background: #fef3c7;
      border: 1px solid #fcd34d;
      color: #92400e;
      font-size: 12px;
      margin-bottom: 8px;
    }
    .xfa-row {
      display: flex;
      justify-content: space-between;
      padding: 5px 8px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 12px;
    }
  `;

  readonly controller = new FormBuilderController();
  pageIndex = 0;
  selectedId: string | null = null;
  drafts: FormFieldDraft[] = [];
  xfaFields: XfaFieldItem[] = [];
  messages: VellumUiMessages = enMessages.ui;
  private nextSeq = 1;
  private unsubscribe: (() => void) | null = null;

  constructor() {
    super();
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

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  addFieldOfType(type: FormBuilderFieldType): FormFieldDraft {
    const seq = this.nextSeq++;
    const draft = this.controller.addField({
      id: `field-${seq}`,
      pageIndex: this.pageIndex,
      type,
      name: `${type}_${seq}`,
      rect: { left: 0.1, top: Math.min(0.85, 0.1 + (seq - 1) * 0.08), width: 0.3, height: 0.05 },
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
              @change=${(e: Event) =>
                this.controller.moveField(
                  selected.id,
                  Number((e.target as HTMLInputElement).value),
                  selected.rect.top,
                )}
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
              @change=${(e: Event) =>
                this.controller.moveField(
                  selected.id,
                  selected.rect.left,
                  Number((e.target as HTMLInputElement).value),
                )}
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
              @change=${(e: Event) =>
                this.controller.resizeField(
                  selected.id,
                  Number((e.target as HTMLInputElement).value),
                  selected.rect.height,
                )}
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
              @change=${(e: Event) =>
                this.controller.resizeField(
                  selected.id,
                  selected.rect.width,
                  Number((e.target as HTMLInputElement).value),
                )}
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
