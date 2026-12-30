import type { FormBuilderController, FormFieldDraft, VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";

export interface SelectedEditorCallbacks {
  optionsSyntax: string;
  getOptionsValue: (selected: FormFieldDraft) => string;
  onOptionsInput: (selected: FormFieldDraft, raw: string) => void;
  onOptionsCommit: (input: HTMLInputElement) => void;
  onOptionsCancel: (input: HTMLInputElement) => boolean;
  onDelete: (selected: FormFieldDraft, trigger: HTMLElement) => void;
}

function renderCoordInput(
  controller: FormBuilderController,
  label: string,
  selected: FormFieldDraft,
  key: "left" | "top" | "width" | "height",
): TemplateResult {
  const isSize = key === "width" || key === "height";
  const onChange = (e: Event) => {
    const input = e.target as HTMLInputElement;
    const value = Number(input.value);
    const next = isSize
      ? controller.resizeField(
          selected.id,
          key === "width" ? value : selected.rect.width,
          key === "height" ? value : selected.rect.height,
        )
      : controller.moveField(
          selected.id,
          key === "left" ? value : selected.rect.left,
          key === "top" ? value : selected.rect.top,
        );
    if (next) input.value = String(next.rect[key]);
  };
  return isSize
    ? html`
        <label>
          <span>${label}</span>
          <input
            type="number"
            step="0.01"
            min="0.01"
            max="1"
            .value=${String(selected.rect[key])}
            @change=${onChange}
          />
        </label>
      `
    : html`
        <label>
          <span>${label}</span>
          <input
            type="number"
            step="0.01"
            min="0"
            max="1"
            .value=${String(selected.rect[key])}
            @change=${onChange}
          />
        </label>
      `;
}

export function renderSelectedFieldEditor(
  controller: FormBuilderController,
  messages: VellumUiMessages,
  selected: FormFieldDraft,
  callbacks: SelectedEditorCallbacks,
): TemplateResult {
  return html`
    <div class="props" data-editing-field=${selected.id}>
      <label>
        <span>${messages.fieldName}</span>
        <input
          type="text"
          data-field-prop="name"
          .value=${selected.name}
          @input=${(e: Event) =>
            controller.updateField(selected.id, {
              name: (e.target as HTMLInputElement).value,
            })}
        />
      </label>
      <label>
        <span>${messages.fieldValue}</span>
        <input
          type="text"
          data-field-prop="defaultValue"
          .value=${selected.defaultValue ?? ""}
          @input=${(e: Event) =>
            controller.updateField(selected.id, {
              defaultValue: (e.target as HTMLInputElement).value,
            })}
        />
      </label>
      ${
        selected.type === "select"
          ? html`
              <label>
                <span>${messages.fieldOptions}</span>
                <input
                  type="text"
                  data-field-prop="options"
                  title=${callbacks.optionsSyntax}
                  aria-description=${callbacks.optionsSyntax}
                  .value=${callbacks.getOptionsValue(selected)}
                  @input=${(e: Event) => {
                    const input = e.target as HTMLInputElement;
                    input.setCustomValidity("");
                    callbacks.onOptionsInput(selected, input.value);
                  }}
                  @change=${(e: Event) => callbacks.onOptionsCommit(e.target as HTMLInputElement)}
                  @blur=${(e: Event) => callbacks.onOptionsCommit(e.target as HTMLInputElement)}
                  @keydown=${(e: KeyboardEvent) => {
                    if (e.isComposing) return;
                    const input = e.target as HTMLInputElement;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      callbacks.onOptionsCommit(input);
                      input.reportValidity();
                    } else if (e.key === "Escape" && callbacks.onOptionsCancel(input)) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                />
              </label>
            `
          : nothing
      }
      <div class="coords">
        ${renderCoordInput(controller, "X", selected, "left")}
        ${renderCoordInput(controller, "Y", selected, "top")}
        ${renderCoordInput(controller, "W", selected, "width")}
        ${renderCoordInput(controller, "H", selected, "height")}
      </div>
      <div class="flags">
        <label>
          <input
            type="checkbox"
            .checked=${Boolean(selected.required)}
            @change=${(e: Event) =>
              controller.updateField(selected.id, {
                required: (e.target as HTMLInputElement).checked,
              })}
          />
          ${messages.fieldRequired}
        </label>
        <label>
          <input
            type="checkbox"
            .checked=${Boolean(selected.readOnly)}
            @change=${(e: Event) =>
              controller.updateField(selected.id, {
                readOnly: (e.target as HTMLInputElement).checked,
              })}
          />
          ${messages.fieldReadOnly}
        </label>
        <button
          type="button"
          class="danger"
          data-action="delete-field"
          @click=${(e: Event) => callbacks.onDelete(selected, e.currentTarget as HTMLElement)}
        >
          ${messages.deleteField}
        </button>
      </div>
    </div>
  `;
}
