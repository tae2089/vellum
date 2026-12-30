import { enMessages, type FormField } from "@vellum-sdk/core";
import { nothing, type TemplateResult } from "lit";
import { describe, expect, it, vi } from "vitest";
import { renderViewerShell, type ViewerShellProps } from "../src/components/viewer-shell.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import { createViewerShellActions } from "../src/controllers/viewer-actions.js";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";
import { annotationStyles } from "../src/styles/annotation-styles.js";

function findLayer(value: unknown): TemplateResult | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const layer = findLayer(item);
      if (layer) return layer;
    }
  }
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as TemplateResult;
    if (template.strings.some((s) => s.includes('part="form-layer"'))) return template;
    return findLayer(template.values);
  }
}

function binding(template: TemplateResult, attr: string) {
  return template.values[template.strings.findIndex((s) => s.endsWith(` ${attr}=`))];
}

function send(template: TemplateResult, name: string, target: object) {
  const handler = binding(template, `@${name}`);
  if (typeof handler !== "function") throw new Error(`Missing ${name} listener`);
  handler({ target });
}

function fixture() {
  const host = { disableForms: false };
  const renderer = new ViewportRenderController();
  const annotations = new AnnotationController();
  const setFormFieldValue = vi.fn(async () => true);
  const types = ["text", "text", "checkbox", "radio", "select"] as const;
  const fields: FormField[] = types.map((type, annotIndex) => ({
    id: `0:${annotIndex}`,
    pageIndex: 0,
    annotIndex,
    name: `field-${annotIndex}`,
    type,
    multiline: annotIndex === 1,
    rect: { left: 0, top: annotIndex * 0.1, width: 0.2, height: 0.05 },
    value: "A",
    checked: false,
    options: ["A", "B"],
    readOnly: false,
  }));
  renderer.pageFormFields.set(0, fields);
  const { onFormFieldChange } = createViewerShellActions({
    host,
    renderer,
    annotations,
    getEngine: () => ({ setFormFieldValue }),
    requestUpdate: vi.fn(),
  } as never);

  function controls(): TemplateResult[] {
    const shell = renderViewerShell({
      viewerState: {
        document: {
          title: "forms.pdf",
          mimeType: "application/pdf",
          pageCount: 1,
          pages: [{ pageIndex: 0, width: 600, height: 800, rotation: 0 }],
        },
        currentPage: 1,
        zoom: 1,
        rotation: 0,
      },
      messages: enMessages.ui,
      viewMode: "single",
      annotations,
      search: new SearchController(),
      pageFormFields: renderer.pageFormFields,
      pageTexts: renderer.pageTexts,
      pageLinks: renderer.pageLinks,
      disableForms: host.disableForms,
      onFormFieldChange,
    } as ViewerShellProps);
    const layer = findLayer(shell);
    if (!layer) throw new Error("Missing form layer");
    const items = layer.values[0];
    return items === nothing ? [] : (items as TemplateResult[]);
  }
  return { host, annotations, fields, controls, setFormFieldValue };
}

describe("disableForms (#1152)", () => {
  it("removes every focusable field, then restores cached values and read-only state", () => {
    const { host, annotations, controls, fields, setFormFieldValue } = fixture();
    expect(annotationStyles.cssText).toMatch(/\.form-layer\s*\{[^}]*var\(--vellum-forms-display,/);
    const before = controls();
    expect(before).toHaveLength(5);
    send(before[0], "input", { value: "B", isConnected: true });
    expect(setFormFieldValue).toHaveBeenCalledExactlyOnceWith(0, 0, "B");
    host.disableForms = true;
    expect(controls()).toEqual([]);
    expect(fields[0].value).toBe("B");
    host.disableForms = false;
    annotations.permissions = { readOnly: true };
    const restored = controls();
    expect(restored).toHaveLength(5);
    expect(binding(restored[0], ".value")).toBe("B");
    expect(restored.every((item) => binding(item, "?disabled"))).toBe(true);
  });

  it("ignores pending paste, blur and change events even before the next render", async () => {
    const { host, fields, controls, setFormFieldValue } = fixture();
    const before = controls();
    const target = { value: "B", checked: true, isConnected: true };
    send(before[0], "paste", target);
    host.disableForms = true;
    send(before[1], "input", target);
    send(before[1], "blur", { ...target });
    for (const control of before) send(control, "change", { ...target });
    await Promise.resolve();
    expect(setFormFieldValue).not.toHaveBeenCalled();
    expect(fields.every((f) => f.value === "A" && !f.checked)).toBe(true);
    expect(controls()).toEqual([]);
  });

  it("rejects detached controls after re-enabling but accepts edits from the new controls", () => {
    const { host, controls, setFormFieldValue } = fixture();
    const before = controls();
    host.disableForms = true;
    expect(controls()).toEqual([]);
    host.disableForms = false;
    const target = { value: "B", checked: true };
    for (const control of before) send(control, "change", { ...target, isConnected: false });
    expect(setFormFieldValue).not.toHaveBeenCalled();
    for (const control of controls()) send(control, "change", { ...target, isConnected: true });
    expect(setFormFieldValue.mock.calls).toEqual([
      [0, 0, "B"],
      [0, 1, "B"],
      [0, 2, true],
      [0, 3, true],
      [0, 4, "B"],
    ]);
  });
});
