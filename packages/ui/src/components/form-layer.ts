import type { FormField, NormalizedRect, Rotation } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { elementStyle, rectStyle } from "../styles/element-style.js";
import {
  type FormLayerCopy,
  type FormLayerOptions,
  getFormCopy,
  resolveFormLayerOptions,
} from "./form-layer-options.js";

export type { FormLayerOptions } from "./form-layer-options.js";
export {
  getActiveFormLayerOptions,
  renderFormMaskNotice,
  renderWithFormLayerOptions,
  resolveFormLayerOptions,
  withHostFormLayer,
} from "./form-layer-options.js";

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

function isSignatureField(field: FormField): boolean {
  return (field.type as string) === "signature";
}

function fieldAriaLabel(field: FormField, fallback: string, masked: boolean, copy: FormLayerCopy) {
  const label = field.name || fallback;
  return masked ? `${label} (${copy.maskedStatus})` : label;
}

function renderMaskedControl(
  field: FormField,
  copy: FormLayerCopy,
  style: ReturnType<typeof elementStyle>,
): TemplateResult | typeof nothing {
  if (field.type === "text") {
    const aria = fieldAriaLabel(field, copy.textField, true, copy);
    if (field.multiline) {
      return html`
        <textarea
          class="form-field-input form-field-masked"
          data-masked="true"
          data-field-type="text"
          data-field-name=${field.name}
          data-annot-index=${field.annotIndex}
          .value=${live(copy.maskedText)}
          disabled
          readonly
          aria-label=${aria}
          ${style}
        ></textarea>
      `;
    }
    return html`
      <input
        class="form-field-input form-field-masked"
        type="text"
        data-masked="true"
        data-field-type="text"
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .value=${live(copy.maskedText)}
        disabled
        readonly
        aria-label=${aria}
        ${style}
      />
    `;
  }
  if (field.type === "checkbox" || field.type === "radio") {
    const fallback = field.type === "radio" ? copy.radioField : copy.checkboxField;
    return html`
      <span
        class="form-field-masked-control form-field-masked-check"
        role="img"
        data-masked="true"
        data-field-type=${field.type}
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        aria-label=${fieldAriaLabel(field, fallback, true, copy)}
        aria-disabled="true"
        ${style}
      >${copy.maskedCheckGlyph}</span>
    `;
  }
  if (field.type === "select") {
    return html`
      <select
        class="form-field-select form-field-masked"
        data-masked="true"
        data-field-type="select"
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .value=${live("")}
        disabled
        aria-label=${fieldAriaLabel(field, copy.selectField, true, copy)}
        ${style}
      >
        <option value="" selected>${copy.maskedSelect}</option>
      </select>
    `;
  }
  if (isSignatureField(field)) {
    const base = field.name ? `${field.name}: ` : "";
    return html`
      <div
        class="form-field-signature"
        role="region"
        data-field-type="signature"
        data-masked="true"
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        aria-label=${`${base}${copy.signatureAriaMasked}`}
        title=${copy.signatureAriaMasked}
        ${style}
      >
        <span class="form-field-signature-label">${copy.signatureLabelMasked}</span>
      </div>
    `;
  }
  return nothing;
}

function renderTextControl(
  field: FormField,
  disabled: boolean,
  copy: FormLayerCopy,
  onChange: FormFieldChangeHandler,
  style: ReturnType<typeof elementStyle>,
): TemplateResult {
  const handleText = (e: Event) =>
    commitTextValue(e.target as HTMLInputElement | HTMLTextAreaElement, field, onChange);
  const handlePaste = (e: Event) => {
    const el = e.target as HTMLInputElement | HTMLTextAreaElement;
    queueMicrotask(() => commitTextValue(el, field, onChange));
  };
  const aria = fieldAriaLabel(field, copy.textField, false, copy);
  if (field.multiline) {
    return html`
      <textarea
        class="form-field-input" maxlength=${field.maxLength ?? nothing}
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .value=${field.value}
        ?disabled=${disabled}
        aria-label=${aria}
        ${style}
        @input=${handleText}
        @paste=${handlePaste}
        @blur=${handleText}
        @change=${handleText}
      ></textarea>
    `;
  }
  return html`
    <input
      class="form-field-input" maxlength=${field.maxLength ?? nothing}
      type=${field.password ? "password" : "text"}
      data-field-name=${field.name}
      data-annot-index=${field.annotIndex}
      .value=${field.value}
      ?disabled=${disabled}
      aria-label=${aria}
      ${style}
      @input=${handleText}
      @paste=${handlePaste}
      @blur=${handleText}
      @change=${handleText}
    />
  `;
}

function renderSelectControl(
  field: FormField,
  disabled: boolean,
  copy: FormLayerCopy,
  onChange: FormFieldChangeHandler,
  style: ReturnType<typeof elementStyle>,
): TemplateResult {
  const items = field.optionItems ?? field.options.map((o) => ({ value: o, label: o }));
  const matchedItem =
    field.value === ""
      ? items.find((item) => item.value === "")
      : items.find((item) => item.value === field.value || item.label === field.value);
  if (field.choiceKind === "editableCombo") {
    const id = `choices-${field.pageIndex}-${field.annotIndex}`;
    const displayed = matchedItem?.label ?? field.value;
    return html`
      <input
        class="form-field-input"
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .value=${displayed}
        list=${id}
        ?disabled=${disabled}
        aria-label=${fieldAriaLabel(field, copy.selectField, false, copy)}
        ${style}
        @change=${(e: Event) => {
          const el = e.target as HTMLInputElement;
          if (!canCommit(el) || el.value === displayed) return;
          const selected = items.find((item) => item.label === el.value);
          onChange(field.pageIndex, field.annotIndex, selected?.value ?? el.value);
        }}
      />
      <datalist id=${id}>
        ${items.map((item) => html`<option value=${item.label}></option>`)}
      </datalist>
    `;
  }
  const hasEmptyOption = items.some((item) => item.value === "");
  const needsPlaceholder = !matchedItem && !hasEmptyOption;
  const selectedValue = matchedItem ? matchedItem.value : "";

  return html`
    <select
      class="form-field-select"
      data-field-name=${field.name}
      data-annot-index=${field.annotIndex}
      .value=${live(selectedValue)}
      ?disabled=${disabled}
      aria-label=${fieldAriaLabel(field, copy.selectField, false, copy)}
      ${style}
      @change=${(e: Event) => {
        const el = e.target as HTMLSelectElement;
        if (canCommit(el)) onChange(field.pageIndex, field.annotIndex, el.value);
      }}
    >
      ${
        needsPlaceholder
          ? html`<option value="" data-placeholder="true" ?selected=${true}>${copy.selectPlaceholder}</option>`
          : nothing
      }
      ${items.map(
        (item) =>
          html`<option value=${item.value} ?selected=${item === matchedItem}>${item.label}</option>`,
      )}
    </select>
  `;
}

function renderSignatureControl(
  field: FormField,
  copy: FormLayerCopy,
  style: ReturnType<typeof elementStyle>,
): TemplateResult {
  const hasValue = field.value.trim().length > 0;
  const status = hasValue ? "signed" : "empty";
  const label = hasValue ? copy.signatureLabelSigned : copy.signatureLabelEmpty;
  const detail = hasValue ? copy.signatureAriaSigned : copy.signatureAriaEmpty;
  const aria = field.name ? `${field.name}: ${detail}` : detail;
  return html`
    <div
      class="form-field-signature"
      role="region"
      tabindex="0"
      data-field-type="signature"
      data-field-name=${field.name}
      data-annot-index=${field.annotIndex}
      data-signature-status=${status}
      aria-label=${aria}
      title=${aria}
      ${style}
    >
      <span class="form-field-signature-label">${label}</span>
      <span class="form-field-signature-note">${copy.signatureUnsupportedNote}</span>
    </div>
  `;
}

function renderFieldControl(
  field: FormField,
  onChange: FormFieldChangeHandler,
  forceReadOnly: boolean,
  masked: boolean,
  copy: FormLayerCopy,
): TemplateResult | typeof nothing {
  // Position in unrotated [0..1] page space; `.form-layer[data-rotation]` rotates
  // controls together with the page so glyphs flow with the document at full width (#1379).
  const style = elementStyle(rectStyle(field.rect));
  if (masked) {
    return renderMaskedControl(field, copy, style);
  }
  const disabled = Boolean(field.readOnly || forceReadOnly);
  if (field.type === "text") {
    return renderTextControl(field, disabled, copy, onChange, style);
  }
  if (field.type === "checkbox" || field.type === "radio") {
    const fallback = field.type === "radio" ? copy.radioField : copy.checkboxField;
    return html`
      <input
        class="form-field-checkbox"
        type=${field.type === "radio" ? "radio" : "checkbox"}
        name=${field.type === "radio" ? field.name : nothing}
        data-field-name=${field.name}
        data-annot-index=${field.annotIndex}
        .checked=${field.checked}
        ?disabled=${disabled}
        aria-label=${fieldAriaLabel(field, fallback, false, copy)}
        ${style}
        @change=${(e: Event) => {
          const el = e.target as HTMLInputElement;
          if (canCommit(el)) onChange(field.pageIndex, field.annotIndex, el.checked);
        }}
      />
    `;
  }
  if (field.type === "select") {
    return renderSelectControl(field, disabled, copy, onChange, style);
  }
  if (isSignatureField(field)) {
    return renderSignatureControl(field, copy, style);
  }
  return nothing;
}

export function renderFormLayer(
  fields: FormField[] | undefined,
  rotation: Rotation,
  onChange: FormFieldChangeHandler,
  forceReadOnly = false,
  disableForms = false,
  options?: FormLayerOptions,
): TemplateResult | typeof nothing {
  if (!fields || fields.length === 0) {
    return nothing;
  }
  const resolved = resolveFormLayerOptions(options);
  const masked = Boolean(resolved.maskFormValues);
  const copy = getFormCopy(resolved.locale);
  const body = disableForms
    ? nothing
    : fields.map((field) => renderFieldControl(field, onChange, forceReadOnly, masked, copy));
  if (!masked && rotation === 0) {
    return html`<div class="form-layer" part="form-layer">${body}</div>`;
  }
  return html`
    <div class="form-layer" part="form-layer" data-rotation=${rotation} ?data-masked=${masked}>
      ${body}
    </div>
  `;
}
