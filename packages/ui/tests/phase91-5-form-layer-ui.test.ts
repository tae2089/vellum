import fs from "node:fs";
import path from "node:path";
import type { FormField } from "@vellum/core";
import { describe, expect, it, vi } from "vitest";
import {
  getActiveFormLayerOptions,
  renderFormLayer,
  renderFormMaskNotice,
  renderWithFormLayerOptions,
  rotateNormalizedRect,
} from "../src/components/form-layer.js";
import { formLayerStyles } from "../src/styles/form-layer-styles.js";

interface TemplateLike {
  strings: TemplateStringsArray;
  values: unknown[];
}

function collectTemplate(tpl: TemplateLike): string {
  let out = "";
  for (let i = 0; i < tpl.strings.length; i++) {
    out += tpl.strings[i] ?? "";
    if (i < tpl.values.length) out += collectMarkup(tpl.values[i]);
  }
  return out;
}

function collectMarkup(value: unknown): string {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) return value.map(collectMarkup).join("");
  if (!value || typeof value !== "object") return "";
  if ("strings" in value && "values" in value) return collectTemplate(value as TemplateLike);
  if ("values" in value && Array.isArray((value as { values: unknown[] }).values)) {
    return collectMarkup((value as { values: unknown[] }).values);
  }
  return "_$litType$" in value ? "" : JSON.stringify(value);
}

function findTemplate(value: unknown, needle: string): TemplateLike | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findTemplate(item, needle);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as TemplateLike;
    if (tpl.strings.some((s) => s.includes(needle))) return tpl;
    for (const v of tpl.values) {
      const found = findTemplate(v, needle);
      if (found) return found;
    }
  }
  return null;
}

function makeSampleFields(): FormField[] {
  return [
    {
      id: "0:0",
      pageIndex: 0,
      annotIndex: 0,
      name: "applicant_name",
      type: "text",
      rect: { left: 0.1, top: 0.1, width: 0.4, height: 0.05 },
      value: "SYNTH_SECRET_VALUE",
      checked: false,
      options: [],
      readOnly: false,
    },
    {
      id: "0:1",
      pageIndex: 0,
      annotIndex: 1,
      name: "notes",
      type: "text",
      multiline: true,
      rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.1 },
      value: "PRIVATE_NOTE_LINE_1234567890",
      checked: false,
      options: [],
      readOnly: false,
    },
    {
      id: "0:2",
      pageIndex: 0,
      annotIndex: 2,
      name: "agree_terms",
      type: "checkbox",
      rect: { left: 0.1, top: 0.35, width: 0.04, height: 0.04 },
      value: "Yes",
      checked: true,
      options: [],
      readOnly: false,
    },
    {
      id: "0:3",
      pageIndex: 0,
      annotIndex: 3,
      name: "plan_tier",
      type: "radio",
      rect: { left: 0.2, top: 0.35, width: 0.04, height: 0.04 },
      value: "Enterprise",
      checked: true,
      options: [],
      readOnly: false,
    },
    {
      id: "0:4",
      pageIndex: 0,
      annotIndex: 4,
      name: "department",
      type: "select",
      rect: { left: 0.1, top: 0.45, width: 0.3, height: 0.05 },
      value: "SecretOpt2",
      checked: false,
      options: ["SecretOpt1", "SecretOpt2"],
      readOnly: false,
    },
    {
      id: "0:5",
      pageIndex: 0,
      annotIndex: 5,
      name: "applicant_sig",
      type: "signature" as FormField["type"],
      rect: { left: 0.1, top: 0.6, width: 0.35, height: 0.08 },
      value: "SIGNER_PAYLOAD_XYZ",
      checked: false,
      options: [],
      readOnly: false,
    },
  ];
}

describe("Phase 91-5 form-layer UI (#1174, #1379, #1604, #1605)", () => {
  it("#1174 masks text, textarea, checkbox, radio, select, and signature without exposing values or length", () => {
    const fields = makeSampleFields();
    const snapshot = JSON.stringify(fields);
    const onChange = vi.fn();
    const maskedHtml = collectMarkup(
      renderFormLayer(fields, 0, onChange, false, false, { maskFormValues: true, locale: "en" }),
    );

    expect(maskedHtml).toContain("data-masked");
    expect(maskedHtml).toContain("form-field-masked");
    expect(maskedHtml).toContain("form-field-masked-check");
    expect(maskedHtml).toContain("••••••");
    expect(maskedHtml).toContain("Masked");
    expect(maskedHtml).toContain("Signature · Masked");

    // No real values, options, or value-derived markers may leak in DOM or aria labels.
    for (const secret of [
      "SYNTH_SECRET_VALUE",
      "PRIVATE_NOTE_LINE_1234567890",
      "SecretOpt1",
      "SecretOpt2",
      "SIGNER_PAYLOAD_XYZ",
      "Enterprise",
      "•".repeat("SYNTH_SECRET_VALUE".length),
    ]) {
      expect(maskedHtml).not.toContain(secret);
    }

    // No event handlers attached while masked.
    expect(maskedHtml).not.toContain("@input=");
    expect(maskedHtml).not.toContain("@change=");
    expect(maskedHtml).not.toContain("@paste=");

    // Checkbox and radio are replaced with non-interactive masked spans (never leaking checked state).
    expect(maskedHtml).not.toContain('type="checkbox"');
    expect(maskedHtml).not.toContain('type="radio"');
    expect(maskedHtml).toContain('role="img"');
    expect(maskedHtml).toContain('aria-disabled="true"');

    // Original field data is untouched, and unmasking restores original values.
    expect(JSON.stringify(fields)).toBe(snapshot);
    const unmaskedHtml = collectMarkup(
      renderFormLayer(fields, 0, onChange, false, false, { maskFormValues: false, locale: "en" }),
    );
    expect(unmaskedHtml).toContain("SYNTH_SECRET_VALUE");
    expect(unmaskedHtml).toContain("SecretOpt2");
    expect(unmaskedHtml).toContain("form-field-checkbox");
  });

  it("#1174 renders localized scope notice with unmask action and restores context cleanly", () => {
    const onMaskChange = vi.fn();
    const enNotice = collectMarkup(
      renderFormMaskNotice({
        maskFormValues: true,
        locale: "en",
        onMaskFormValuesChange: onMaskChange,
      }),
    );
    expect(enNotice).toContain("print");
    expect(enNotice).toContain("export");
    expect(enNotice).toContain("body text");
    expect(enNotice).toContain("unsupported");
    expect(enNotice).toContain("Show values");

    const koNotice = collectMarkup(
      renderFormMaskNotice({
        maskFormValues: true,
        locale: "ko",
        onMaskFormValuesChange: onMaskChange,
      }),
    );
    expect(koNotice).toContain("인쇄");
    expect(koNotice).toContain("내보내기");
    expect(koNotice).toContain("본문 글자");
    expect(koNotice).toContain("미지원");
    expect(koNotice).toContain("값 표시");

    expect(renderFormMaskNotice({ maskFormValues: false, locale: "en" })).not.toBeNull();
    expect(collectMarkup(renderFormMaskNotice({ maskFormValues: false, locale: "en" }))).toBe("");

    // Nested context restores even if inner callback throws.
    expect(getActiveFormLayerOptions()).toEqual({});
    expect(() =>
      renderWithFormLayerOptions({ maskFormValues: true, locale: "ko" }, () => {
        expect(getActiveFormLayerOptions().maskFormValues).toBe(true);
        expect(getActiveFormLayerOptions().locale).toBe("ko");
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(getActiveFormLayerOptions()).toEqual({});
  });

  it("#1174 uses opaque masked backgrounds and exposes props on @vellum/react and @vellum/vue", () => {
    const cssText = formLayerStyles.cssText;
    expect(cssText).toContain("background: #e2e8f0;");
    expect(cssText).toContain("container-type: size;");

    const reactSrc = fs.readFileSync(path.resolve("packages/react/src/index.ts"), "utf8");
    expect(reactSrc).toContain("maskFormValues?: boolean");
    expect(reactSrc).toContain('"mask-form-values": props.maskFormValues ? "" : undefined');
    expect(reactSrc).toContain("mask-form-values-change");

    const vueSrc = fs.readFileSync(path.resolve("packages/vue/src/index.ts"), "utf8");
    expect(vueSrc).toContain("maskFormValues: { type: Boolean, default: false }");
    expect(vueSrc).toContain('"mask-form-values": props.maskFormValues ? "" : undefined');
    expect(vueSrc).toContain("mask-form-values-change");
  });

  it("#1379 rotates form layer with unrotated field coords for 90/180/270 degrees", () => {
    const rect = { left: 0.1, top: 0.2, width: 0.45, height: 0.05 };
    const field: FormField = {
      id: "0:0",
      pageIndex: 0,
      annotIndex: 0,
      name: "Applicant Name",
      type: "text",
      rect,
      value: "홍길동 신청서",
      checked: false,
      options: [],
      readOnly: false,
    };
    const cssText = formLayerStyles.cssText;
    for (const rot of [0, 90, 180, 270] as const) {
      const html = collectMarkup(renderFormLayer([field], rot, vi.fn()));
      if (rot > 0) {
        expect(html).toContain(`data-rotation=${rot}`);
        expect(cssText).toContain(`.form-layer[data-rotation="${rot}"]`);
        expect(cssText).toContain(`rotate(${rot}deg)`);
      }
      // Control keeps unrotated full width (45%) and height (5%) inside the rotated layer.
      expect(html).toContain("45.0000%");
      expect(html).toContain("5.0000%");
    }
    expect(rotateNormalizedRect(rect, 90).height).toBeCloseTo(0.45, 6);
  });

  it("#1604 shows blank/placeholder option for unselected or unmatched comboboxes without selecting first option", () => {
    const baseSelect: FormField = {
      id: "0:0",
      pageIndex: 0,
      annotIndex: 0,
      name: "select_1",
      type: "select",
      rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      value: "",
      checked: false,
      options: ["Option 1", "Option 2"],
      readOnly: false,
    };

    const emptyEn = collectMarkup(
      renderFormLayer([baseSelect], 0, vi.fn(), false, false, { locale: "en" }),
    );
    expect(emptyEn).toContain('data-placeholder="true"');
    expect(emptyEn).toContain("— Select —");
    expect(emptyEn).toContain('<option value="" data-placeholder="true" ?selected=true');
    // Real options must NOT be marked selected when field value is empty.
    const selectTpl = findTemplate(
      renderFormLayer([baseSelect], 0, vi.fn(), false, false, { locale: "en" }),
      "<select",
    );
    expect(selectTpl).not.toBeNull();
    const optionsArr = selectTpl?.values.find((v) => Array.isArray(v)) as TemplateLike[];
    expect(optionsArr).toHaveLength(2);
    for (const optTpl of optionsArr) {
      expect(collectMarkup(optTpl)).not.toContain("selected=true");
    }

    const emptyKo = collectMarkup(
      renderFormLayer([baseSelect], 0, vi.fn(), false, false, { locale: "ko" }),
    );
    expect(emptyKo).toContain("— 선택 —");

    // Empty value must NOT falsely match an option whose value is non-empty and label is empty.
    const blankLabelField: FormField = {
      ...baseSelect,
      optionItems: [
        { value: "opt1", label: "" },
        { value: "opt2", label: "Option 2" },
      ],
    };
    const blankLabelHtml = collectMarkup(renderFormLayer([blankLabelField], 0, vi.fn()));
    expect(blankLabelHtml).toContain('data-placeholder="true"');

    // Explicit empty option should NOT produce a duplicate placeholder.
    const explicitEmptyField: FormField = {
      ...baseSelect,
      optionItems: [
        { value: "", label: "None" },
        { value: "opt1", label: "Option 1" },
      ],
    };
    const explicitEmptyHtml = collectMarkup(renderFormLayer([explicitEmptyField], 0, vi.fn()));
    expect(explicitEmptyHtml).not.toContain("data-placeholder");
    expect(explicitEmptyHtml).toContain("None");

    // Explicitly selected first option keeps display == value with no placeholder.
    const selectedFirst = { ...baseSelect, value: "Option 1" };
    const selectedHtml = collectMarkup(renderFormLayer([selectedFirst], 0, vi.fn()));
    expect(selectedHtml).not.toContain("data-placeholder");
    expect(selectedHtml).toContain("Option 1");

    // Matching by label selects that optionItem.
    const labelMatched: FormField = {
      ...baseSelect,
      value: "Korea",
      optionItems: [
        { value: "KR", label: "Korea" },
        { value: "US", label: "United States" },
      ],
    };
    const labelMatchedHtml = collectMarkup(renderFormLayer([labelMatched], 0, vi.fn()));
    expect(labelMatchedHtml).not.toContain("data-placeholder");
    expect(labelMatchedHtml).toContain("Korea");
  });

  it("#1605 renders empty and signed signature fields with status and inline unsupported notice", () => {
    const emptySig: FormField = {
      id: "0:1",
      pageIndex: 0,
      annotIndex: 1,
      name: "signature_2",
      type: "signature" as FormField["type"],
      rect: { left: 0.1, top: 0.5, width: 0.3, height: 0.08 },
      value: "",
      checked: false,
      options: [],
      readOnly: false,
    };
    const enHtml = collectMarkup(
      renderFormLayer([emptySig], 0, vi.fn(), false, false, { locale: "en" }),
    );
    expect(enHtml).toContain("form-field-signature");
    expect(enHtml).toContain('data-field-type="signature"');
    expect(enHtml).toContain("data-signature-status=empty");
    expect(enHtml).toContain("signature_2");
    expect(enHtml).toContain("Signature · Unsigned");
    expect(enHtml).toContain("Inline entry unsupported");

    const koHtml = collectMarkup(
      renderFormLayer([emptySig], 0, vi.fn(), false, false, { locale: "ko" }),
    );
    expect(koHtml).toContain("서명란 · 미서명");
    expect(koHtml).toContain("직접 서명 입력 미지원");

    const signedSig: FormField = { ...emptySig, value: "RAW_SIG_BYTES_DO_NOT_ECHO" };
    const signedHtml = collectMarkup(
      renderFormLayer([signedSig], 0, vi.fn(), false, false, { locale: "en" }),
    );
    expect(signedHtml).toContain("data-signature-status=signed");
    expect(signedHtml).toContain("Signature · Signed");
    expect(signedHtml).not.toContain("RAW_SIG_BYTES_DO_NOT_ECHO");
  });
});
