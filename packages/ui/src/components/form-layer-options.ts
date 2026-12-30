import { getMessages, type VellumLocale } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";

export interface FormLayerOptions {
  maskFormValues?: boolean;
  locale?: VellumLocale;
  onMaskFormValuesChange?: (maskFormValues: boolean) => void;
}

export interface FormLayerCopy {
  textField: string;
  checkboxField: string;
  radioField: string;
  selectField: string;
  selectPlaceholder: string;
  maskedText: string;
  maskedSelect: string;
  maskedCheckGlyph: string;
  maskedStatus: string;
  signatureLabelEmpty: string;
  signatureLabelSigned: string;
  signatureLabelMasked: string;
  signatureUnsupportedNote: string;
  signatureAriaEmpty: string;
  signatureAriaSigned: string;
  signatureAriaMasked: string;
  maskNotice: string;
  unmaskAction: string;
}

export function getFormCopy(locale?: VellumLocale): FormLayerCopy {
  const ui = getMessages(locale).ui;
  return {
    textField: ui.formTextField ?? "",
    checkboxField: ui.formCheckboxField ?? "",
    radioField: ui.formRadioField ?? "",
    selectField: ui.formSelectField ?? "",
    selectPlaceholder: ui.formSelectPlaceholder ?? "",
    maskedText: ui.formMaskedText ?? "",
    maskedSelect: ui.formMaskedSelect ?? "",
    maskedCheckGlyph: ui.formMaskedCheckGlyph ?? "",
    maskedStatus: ui.formMaskedStatus ?? "",
    signatureLabelEmpty: ui.formSignatureLabelEmpty ?? "",
    signatureLabelSigned: ui.formSignatureLabelSigned ?? "",
    signatureLabelMasked: ui.formSignatureLabelMasked ?? "",
    signatureUnsupportedNote: ui.formSignatureUnsupportedNote ?? "",
    signatureAriaEmpty: ui.formSignatureAriaEmpty ?? "",
    signatureAriaSigned: ui.formSignatureAriaSigned ?? "",
    signatureAriaMasked: ui.formSignatureAriaMasked ?? "",
    maskNotice: ui.formMaskNotice ?? "",
    unmaskAction: ui.formUnmaskAction ?? "",
  };
}

const optionContextStack: FormLayerOptions[] = [];

export function getActiveFormLayerOptions(): FormLayerOptions {
  return optionContextStack[optionContextStack.length - 1] ?? {};
}

export function resolveFormLayerOptions(overrides?: FormLayerOptions): FormLayerOptions {
  const prev = getActiveFormLayerOptions();
  return {
    maskFormValues: overrides?.maskFormValues ?? prev.maskFormValues,
    locale: overrides?.locale ?? prev.locale,
    onMaskFormValuesChange: overrides?.onMaskFormValuesChange ?? prev.onMaskFormValuesChange,
  };
}

export function renderWithFormLayerOptions<T>(options: FormLayerOptions, fn: () => T): T {
  optionContextStack.push(resolveFormLayerOptions(options));
  try {
    return fn();
  } finally {
    optionContextStack.pop();
  }
}

export function withHostFormLayer<T>(
  host: EventTarget & { maskFormValues: boolean; locale: VellumLocale },
  fn: () => T,
): T {
  const onMaskFormValuesChange = (next: boolean) => {
    if (host.maskFormValues === next) return;
    host.maskFormValues = next;
    host.dispatchEvent(
      new CustomEvent("mask-form-values-change", {
        detail: { maskFormValues: next },
        bubbles: true,
        composed: true,
      }),
    );
  };
  return renderWithFormLayerOptions(
    { maskFormValues: host.maskFormValues, locale: host.locale, onMaskFormValuesChange },
    fn,
  );
}

export function renderFormMaskNotice(options?: FormLayerOptions): TemplateResult | typeof nothing {
  const resolved = resolveFormLayerOptions(options);
  if (!resolved.maskFormValues) return nothing;
  const copy = getFormCopy(resolved.locale);
  const onChange = resolved.onMaskFormValuesChange;
  return html`
    <div class="form-mask-notice" role="status" aria-live="polite" data-mask-forms-notice>
      <span>${copy.maskNotice}</span>
      ${
        onChange
          ? html`<button
              type="button"
              class="form-mask-notice-btn"
              data-action="unmask-form-values"
              @click=${() => onChange(false)}
            >
              ${copy.unmaskAction}
            </button>`
          : nothing
      }
    </div>
  `;
}
