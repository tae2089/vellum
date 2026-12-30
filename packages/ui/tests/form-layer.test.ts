import type { FormField } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderFormLayer } from "../src/components/form-layer.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  if (value && typeof value === "object" && "strings" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    let out = "";
    for (let i = 0; i < tpl.strings.length; i++) {
      out += tpl.strings[i] ?? "";
      if (i < tpl.values.length) out += collectMarkupText(tpl.values[i]);
    }
    return out;
  }
  return "";
}

describe("form-layer & expanded annotations", () => {
  it("renders text, checkbox, and select AcroForm controls", () => {
    const fields: FormField[] = [
      {
        id: "0:0",
        pageIndex: 0,
        annotIndex: 0,
        name: "applicant_name",
        type: "text",
        rect: { left: 0.1, top: 0.2, width: 0.4, height: 0.05 },
        value: "홍길동",
        checked: false,
        options: [],
        readOnly: false,
      },
      {
        id: "0:1",
        pageIndex: 0,
        annotIndex: 1,
        name: "agree_terms",
        type: "checkbox",
        rect: { left: 0.1, top: 0.3, width: 0.04, height: 0.04 },
        value: "Yes",
        checked: true,
        options: [],
        readOnly: false,
      },
      {
        id: "0:2",
        pageIndex: 0,
        annotIndex: 2,
        name: "role",
        type: "select",
        rect: { left: 0.1, top: 0.4, width: 0.3, height: 0.05 },
        value: "Admin",
        checked: false,
        options: ["User", "Admin"],
        readOnly: false,
      },
    ];
    const html = collectMarkupText(renderFormLayer(fields, 0, vi.fn()));
    expect(html).toContain("form-field-input");
    expect(html).toContain("applicant_name");
    expect(html).toContain("form-field-checkbox");
    expect(html).toContain("agree_terms");
    expect(html).toContain("form-field-select");
    expect(html).toContain("Admin");
  });

  it("supports underline, strikeOut, and freeText in AnnotationController", () => {
    const ctrl = new AnnotationController();

    ctrl.setTool("underline");
    ctrl.startDraft(0, { x: 0.1, y: 0.1 }, 0, "text");
    ctrl.moveDraft({ x: 0.5, y: 0.15 }, 0);
    expect(ctrl.finishDraft()?.kind.type).toBe("underline");

    ctrl.setTool("strikeOut");
    ctrl.startDraft(0, { x: 0.1, y: 0.2 }, 0, "text");
    ctrl.moveDraft({ x: 0.5, y: 0.25 }, 0);
    expect(ctrl.finishDraft()?.kind.type).toBe("strikeOut");

    ctrl.setTool("freeText");
    ctrl.noteText = "검토 완료";
    const ft = ctrl.startDraft(0, { x: 0.2, y: 0.3 }, 0, "fallback");
    expect(ft?.kind).toEqual({ type: "freeText", text: "검토 완료", fontSize: 14 });
  });
});
