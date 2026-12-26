import type { FormField, NormalizedRect, Rotation } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";

export type FormFieldChangeHandler = (
  pageIndex: number,
  annotIndex: number,
  value: string | boolean,
) => void;

/** Rotates a normalized `[0..1]` page-space rectangle to match viewport rotation (#554). */
export function rotateNormalizedRect(rect: NormalizedRect, rotation: Rotation): NormalizedRect {
  const { left, top, width, height } = rect;
  switch (rotation) {
    case 90:
      return { left: 1 - top - height, top: left, width: height, height: width };
    case 180:
      return { left: 1 - left - width, top: 1 - top - height, width, height };
    case 270:
      return { left: top, top: 1 - left - width, width: height, height: width };
    default:
      return { left, top, width, height };
  }
}

function fieldStyle(field: FormField, rotation: Rotation): string {
  const { left, top, width, height } = rotateNormalizedRect(field.rect, rotation);
  return [
    `left:${(left * 100).toFixed(4)}%`,
    `top:${(top * 100).toFixed(4)}%`,
    `width:${(width * 100).toFixed(4)}%`,
    `height:${(height * 100).toFixed(4)}%`,
  ].join(";");
}

const lastEmittedText = new WeakMap<
  Element,
  { fieldId: string; emitted: string; seenProp: string }
>();

// Ignore late events from a previous set of controls, even if forms are enabled again.
function canCommit(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean {
  return !el.disabled && el.isConnected !== false;
}

function commitTextValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  field: FormField,
  onChange: FormFieldChangeHandler,
): void {
  if (!canCommit(el)) return;
  const prevState = lastEmittedText.get(el);
  const stillValid =
    prevState &&
    prevState.fieldId === field.id &&
    (field.value === prevState.emitted || field.value === prevState.seenProp);
  const prev = stillValid ? prevState.emitted : field.value;
  if (el.value === prev) return;
  lastEmittedText.set(el, { fieldId: field.id, emitted: el.value, seenProp: field.value });
  onChange(field.pageIndex, field.annotIndex, el.value);
}

function renderFieldControl(
  field: FormField,
  rotation: Rotation,
  onChange: FormFieldChangeHandler,
  forceReadOnly = false,
): TemplateResult | typeof nothing {
  const style = fieldStyle(field, rotation);
  const disabled = Boolean(field.readOnly || forceReadOnly);
  if (field.type === "text") {
    const handleText = (e: Event) =>
      commitTextValue(e.target as HTMLInputElement | HTMLTextAreaElement, field, onChange);
    const handlePaste = (e: Event) => {
      const el = e.target as HTMLInputElement | HTMLTextAreaElement;
      queueMicrotask(() => commitTextValue(el, field, onChange));
    };
    if (field.multiline) {
      return html`
        <textarea
          class="form-field-input"
          data-field-name=${field.name}
          data-annot-index=${field.annotIndex}
          .value=${field.value}
          ?disabled=${disabled}
          aria-label=${field.name || "Text field"}
          style="${style};resize:none;white-space:pre-wrap;"
          @input=${handleText}
          @paste=${handlePaste}
          @blur=${handleText}
          @change=${handleText}
        ></textarea>
      `;
    }
    return html`
      <input
        class="form-field-input"
        type=${field.password ? "password" : "text"}
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .value=${field.value}
        ?disabled=${disabled}
        aria-label=${field.name || "Text field"}
        style=${style}
        @input=${handleText}
        @paste=${handlePaste}
        @blur=${handleText}
        @change=${handleText}
      />
    `;
  }
  if (field.type === "checkbox" || field.type === "radio") {
    return html`
      <input
        class="form-field-checkbox"
        type=${field.type === "radio" ? "radio" : "checkbox"}
        name=${field.type === "radio" ? field.name : nothing}
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .checked=${field.checked}
        ?disabled=${disabled}
        aria-label=${field.name || "Checkbox field"}
        style=${style}
        @change=${(e: Event) => {
          const el = e.target as HTMLInputElement;
          if (canCommit(el)) onChange(field.pageIndex, field.annotIndex, el.checked);
        }}
      />
    `;
  }
  if (field.type === "select") {
    const items = field.optionItems ?? field.options.map((o) => ({ value: o, label: o }));
    return html`
      <select
        class="form-field-select"
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        ?disabled=${disabled}
        aria-label=${field.name || "Select field"}
        style=${style}
        @change=${(e: Event) => {
          const el = e.target as HTMLSelectElement;
          if (canCommit(el)) onChange(field.pageIndex, field.annotIndex, el.value);
        }}
      >
        ${items.map(
          (item) =>
            html`<option
              value=${item.value}
              ?selected=${item.value === field.value || item.label === field.value}
            >
              ${item.label}
            </option>`,
        )}
      </select>
    `;
  }
  return nothing;
}

export function renderFormLayer(
  fields: FormField[] | undefined,
  rotation: Rotation,
  onChange: FormFieldChangeHandler,
  forceReadOnly = false,
  disableForms = false,
): TemplateResult | typeof nothing {
  if (!fields || fields.length === 0) {
    return nothing;
  }
  return html`
    <div class="form-layer" part="form-layer">
      ${disableForms ? nothing : fields.map((field) => renderFieldControl(field, rotation, onChange, forceReadOnly))}
    </div>
  `;
}
