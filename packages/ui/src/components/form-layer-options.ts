import type { VellumLocale } from "@vellum/core";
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

const EN_COPY: FormLayerCopy = {
  textField: "Text field",
  checkboxField: "Checkbox field",
  radioField: "Radio field",
  selectField: "Select field",
  selectPlaceholder: "— Select —",
  maskedText: "••••••",
  maskedSelect: "Masked",
  maskedCheckGlyph: "—",
  maskedStatus: "value masked",
  signatureLabelEmpty: "Signature · Unsigned",
  signatureLabelSigned: "Signature · Signed",
  signatureLabelMasked: "Signature · Masked",
  signatureUnsupportedNote: "Inline entry unsupported",
  signatureAriaEmpty: "Unsigned signature field. Inline signature entry is not supported.",
  signatureAriaSigned: "Signed signature field. Inline signature entry is not supported.",
  signatureAriaMasked: "Signature field value is masked. Editing is paused.",
  maskNotice:
    "Form values are masked in this view. Editing is paused. Does not apply to print, export, PDF body text, or unsupported field types.",
  unmaskAction: "Show values",
};

const KO_COPY: FormLayerCopy = {
  textField: "텍스트 입력란",
  checkboxField: "체크박스",
  radioField: "라디오 버튼",
  selectField: "선택 목록",
  selectPlaceholder: "— 선택 —",
  maskedText: "••••••",
  maskedSelect: "가려짐",
  maskedCheckGlyph: "—",
  maskedStatus: "값 가림",
  signatureLabelEmpty: "서명란 · 미서명",
  signatureLabelSigned: "서명란 · 서명됨",
  signatureLabelMasked: "서명란 · 가려짐",
  signatureUnsupportedNote: "직접 서명 입력 미지원",
  signatureAriaEmpty: "미서명 서명란입니다. 직접 서명 입력은 지원하지 않습니다.",
  signatureAriaSigned: "서명된 서명란입니다. 직접 서명 입력은 지원하지 않습니다.",
  signatureAriaMasked: "서명란 값이 가려져 있으며 편집이 중지되었습니다.",
  maskNotice:
    "보기 화면에서 양식 입력값이 가려지고 편집이 일시 중지됩니다. 인쇄·내보내기·본문 글자 및 미지원 필드에는 적용되지 않습니다.",
  unmaskAction: "값 표시",
};

export function getFormCopy(locale?: VellumLocale): FormLayerCopy {
  return locale === "ko" ? KO_COPY : EN_COPY;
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
