import {
  enMessages,
  FormBuilderController,
  type FormBuilderFieldType,
  type FormFieldDraft,
  getMessages,
  type VellumLocale,
  type VellumUiMessages,
  type XfaFieldItem,
} from "@vellum-sdk/core";
import { html, LitElement, nothing, type PropertyValues, type TemplateResult } from "lit";
import { actionConfirmationStyles } from "../styles/action-confirmation-styles.js";
import { formBuilderStyles } from "../styles/form-builder-styles.js";
import { touchTargetStyles } from "../styles/touch-target-styles.js";
import {
  type BuilderNotice,
  type FormBuilderImportApplyResult,
  type PendingDialogState,
  runDeleteFieldConfirmation,
  runImportJsonConfirmation,
} from "./form-builder-dialogs.js";
import { renderSelectedFieldEditor } from "./form-builder-editor.js";
import {
  areStringArraysEqual,
  formatOptionsText,
  getListItemTabIndex,
  handleFieldListKeydown,
  nextFieldSequence,
  parseOptionsText,
} from "./form-builder-helpers.js";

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
    layoutWarning: { state: true },
    importNotice: { state: true },
    pageIndex: { type: Number },
    locale: { type: String },
    xfaFields: { attribute: false },
    messages: { attribute: false },
  };

  static styles = [actionConfirmationStyles, formBuilderStyles, touchTargetStyles];

  readonly controller = new FormBuilderController();
  pageIndex = 0;
  locale?: VellumLocale;
  selectedId: string | null = null;
  drafts: FormFieldDraft[] = [];
  layoutWarning: string | null = null;
  importNotice: BuilderNotice | null = null;
  xfaFields: XfaFieldItem[] = [];
  messages: VellumUiMessages = enMessages.ui;
  pendingDialog: PendingDialogState | null = null;
  private nextSeq = 1;
  private unsubscribe: (() => void) | null = null;
  private optionsDraftFieldId: string | null = null;
  private optionsDraftText: string | null = null;

  private ensureSubscribed(): void {
    if (this.unsubscribe) return;
    this.drafts = this.controller.listFields();
    this.unsubscribe = this.controller.subscribe((list) => {
      this.drafts = list;
      if (this.pendingDialog && !this.pendingDialog.isCurrent()) {
        this.pendingDialog.controller.abort();
      }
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
    this.pendingDialog?.controller.abort();
    super.disconnectedCallback();
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  clearOptionsDraft(): void {
    this.optionsDraftFieldId = null;
    this.optionsDraftText = null;
    this.shadowRoot
      ?.querySelector<HTMLInputElement>('input[data-field-prop="options"]')
      ?.setCustomValidity("");
  }

  asAnchor(): HTMLElement {
    return this;
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("locale") && this.locale) {
      const isInitialDefaultMessages =
        changed.has("messages") &&
        changed.get("messages") === undefined &&
        this.messages === enMessages.ui;
      if (!changed.has("messages") || isInitialDefaultMessages) {
        this.messages = getMessages(this.locale).ui;
      }
    }
    if (changed.has("pageIndex")) {
      this.layoutWarning = null;
    }
    if (changed.has("selectedId") && this.optionsDraftFieldId !== this.selectedId) {
      this.clearOptionsDraft();
    }
    const pending = this.pendingDialog;
    if (
      pending &&
      (changed.has("selectedId") ||
        changed.has("xfaFields") ||
        changed.has("drafts") ||
        changed.has("messages") ||
        changed.has("locale") ||
        !pending.isCurrent())
    ) {
      pending.controller.abort();
    }
  }

  /** Finds an open non-overlapping slot on the current page, or warns when full (#1526). */
  addFieldOfType(type: FormBuilderFieldType): FormFieldDraft | null {
    const existing = this.controller.listFields();
    const onPage = existing.filter((f) => f.pageIndex === this.pageIndex);
    const rect = FormBuilderController.findNextAvailableRect(onPage);
    if (!rect) {
      this.layoutWarning = this.messages.formBuilderPageFull.replace(
        "{page}",
        String(this.pageIndex + 1),
      );
      return null;
    }
    this.layoutWarning = null;
    this.importNotice = null;
    const seq = nextFieldSequence(existing, this.nextSeq);
    this.nextSeq = seq + 1;
    const draft = this.controller.addField({
      id: `field-${seq}`,
      pageIndex: this.pageIndex,
      type,
      name: `${type}_${seq}`,
      rect,
      ...(type === "select"
        ? {
            options: [
              `${this.messages.formBuilderOptionLabel ?? "Option"} 1`,
              `${this.messages.formBuilderOptionLabel ?? "Option"} 2`,
            ],
          }
        : {}),
    });
    this.selectedId = draft.id;
    return draft;
  }

  /** Normalizes and commits any in-progress raw choice options text (#1369). */
  commitPendingOptions(input?: HTMLInputElement): void {
    const fieldId = this.optionsDraftFieldId;
    const raw = this.optionsDraftText;
    if (fieldId !== null && raw !== null) {
      const parsed = parseOptionsText(raw);
      if (parsed === null) {
        input?.setCustomValidity(this.optionsSyntax);
        return;
      }
      this.clearOptionsDraft();
      const current = this.controller.getField(fieldId);
      if (current && !areStringArraysEqual(parsed, current.options)) {
        this.controller.updateField(fieldId, { options: parsed });
      }
    }
    if (input) this.restoreOptionsInput(input);
  }

  private get optionsSyntax(): string {
    return (
      this.messages.formBuilderOptionSyntax ??
      getMessages(this.locale ?? "en").ui.formBuilderOptionSyntax ??
      this.messages.fieldOptions
    );
  }

  private restoreOptionsInput(input: HTMLInputElement): void {
    const field = this.selectedId ? this.controller.getField(this.selectedId) : undefined;
    input.setCustomValidity("");
    input.value = formatOptionsText(field?.options);
  }

  /** Confirms field deletion showing only page number and localized type (#1240). */
  requestDeleteField(target: FormFieldDraft, trigger: HTMLElement): Promise<boolean> {
    return runDeleteFieldConfirmation(this, target, trigger);
  }

  /** Previews and atomically applies form design JSON with diff counts only (#1241). */
  requestImportJson(
    json: string,
    trigger?: HTMLElement,
    pageCount?: number,
  ): Promise<FormBuilderImportApplyResult> {
    return runImportJsonConfirmation(this, json, trigger, pageCount);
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

  private renderImportControl(): TemplateResult {
    return html`
      <button
        type="button"
        data-action="import-json"
        @click=${() => {
          this.shadowRoot
            ?.querySelector<HTMLInputElement>('input[data-input="import-json-file"]')
            ?.click();
        }}
      >
        ${this.messages.importFormJson}
      </button>
      <input
        type="file"
        accept=".json,application/json"
        class="hidden-file-input"
        data-input="import-json-file"
        @change=${async (e: Event) => {
          const input = e.target as HTMLInputElement;
          const file = input.files?.[0];
          input.value = "";
          if (!file) return;
          const trigger =
            this.shadowRoot?.querySelector<HTMLElement>('button[data-action="import-json"]') ??
            undefined;
          await this.requestImportJson(await file.text(), trigger);
        }}
      />
    `;
  }

  protected render(): TemplateResult {
    if (this.xfaFields.length > 0) {
      return this.renderXfaReadOnly();
    }
    const selected = this.drafts.find((d) => d.id === this.selectedId) ?? null;
    return html`
      <div class="panel" data-mode="acroform-builder">
        <div class="header-row">
          <h4>${this.messages.formBuilderTitle}</h4>
          ${this.renderImportControl()}
        </div>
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
        ${
          this.layoutWarning
            ? html`<div class="notice warning" role="alert" data-notice="page-full">${this.layoutWarning}</div>`
            : nothing
        }
        ${
          this.importNotice
            ? html`<div class="notice ${this.importNotice.kind}" role="alert" data-notice="import-status">${this.importNotice.text}</div>`
            : nothing
        }
        <div class="list" role="listbox" aria-label=${this.messages.formBuilderFieldList}>
          ${this.drafts.map(
            (field, index) => html`
              <button
                type="button"
                class="list-item"
                role="option"
                data-field-id=${field.id}
                data-selected=${field.id === this.selectedId ? "true" : "false"}
                aria-selected=${field.id === this.selectedId ? "true" : "false"}
                tabindex=${getListItemTabIndex(field.id, index, this.selectedId, this.drafts)}
                @click=${() => {
                  this.selectedId = field.id;
                }}
                @keydown=${(e: KeyboardEvent) =>
                  handleFieldListKeydown(e, this.drafts, index, this.shadowRoot, (id) => {
                    this.selectedId = id;
                  })}
              >
                <span><strong>${field.name}</strong> · ${field.type}</span>
                <span>p.${field.pageIndex + 1}</span>
              </button>
            `,
          )}
        </div>
        ${
          selected
            ? renderSelectedFieldEditor(this.controller, this.messages, selected, {
                optionsSyntax: this.optionsSyntax,
                getOptionsValue: (f) =>
                  this.optionsDraftFieldId === f.id && this.optionsDraftText !== null
                    ? this.optionsDraftText
                    : formatOptionsText(f.options),
                onOptionsInput: (f, raw) => {
                  this.optionsDraftFieldId = f.id;
                  this.optionsDraftText = raw;
                },
                onOptionsCommit: (input) => this.commitPendingOptions(input),
                onOptionsCancel: (input) => {
                  if (this.optionsDraftFieldId === null) return false;
                  this.clearOptionsDraft();
                  this.restoreOptionsInput(input);
                  return true;
                },
                onDelete: (f, trigger) => {
                  void this.requestDeleteField(f, trigger);
                },
              })
            : nothing
        }
      </div>
    `;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("vellum-form-builder")) {
  customElements.define("vellum-form-builder", VellumFormBuilderElement);
}
