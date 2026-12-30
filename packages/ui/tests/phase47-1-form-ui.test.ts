import type { FormField } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { VellumFormBuilderElement } from "../src/components/form-builder.js";
import { renderFormLayer } from "../src/components/form-layer.js";

interface TemplateLike {
  strings: TemplateStringsArray;
  values: unknown[];
}

function findTemplateWithBinding(value: unknown, needle: string): TemplateLike | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findTemplateWithBinding(item, needle);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const tpl = value as TemplateLike;
    if (tpl.strings.some((s) => s.includes(needle))) return tpl;
    for (const v of tpl.values) {
      const found = findTemplateWithBinding(v, needle);
      if (found) return found;
    }
  }
  return null;
}

function getEventHandler(tpl: TemplateLike, attr: string): ((e: Event) => void) | undefined {
  for (let i = 0; i < tpl.strings.length - 1; i++) {
    const s = tpl.strings[i] ?? "";
    if (new RegExp(`${attr}\\s*=\\s*$`).test(s) && typeof tpl.values[i] === "function") {
      return tpl.values[i] as (e: Event) => void;
    }
  }
  return undefined;
}

describe("Phase 47-1 UI form fixes", () => {
  it("#1515 emits text changes on input/paste/blur/change without duplicating identical values", async () => {
    const onChange = vi.fn();
    const field: FormField = {
      id: "0:0",
      pageIndex: 0,
      annotIndex: 0,
      name: "Applicant Name",
      type: "text",
      value: "Test 123",
      checked: false,
      options: [],
      readOnly: false,
      rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
    };
    const rendered = renderFormLayer([field], 0, onChange);
    const tpl = findTemplateWithBinding(rendered, "@paste=");
    expect(tpl).not.toBeNull();
    const onInput = getEventHandler(tpl as TemplateLike, "@input");
    const onPaste = getEventHandler(tpl as TemplateLike, "@paste");
    const onBlur = getEventHandler(tpl as TemplateLike, "@blur");
    const onChangeEv = getEventHandler(tpl as TemplateLike, "@change");
    expect(onInput).toBeTypeOf("function");
    expect(onPaste).toBeTypeOf("function");
    expect(onBlur).toBeTypeOf("function");
    expect(onChangeEv).toBeTypeOf("function");

    const fakeInput = { value: "MacPaste 789" } as unknown as HTMLInputElement;
    const ev = { target: fakeInput } as unknown as Event;
    onPaste?.(ev);
    await Promise.resolve();
    onInput?.(ev);
    onBlur?.(ev);
    onChangeEv?.(ev);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(0, 0, "MacPaste 789");

    // Re-emitting after value changes again should fire once.
    fakeInput.value = "Updated 999";
    onInput?.(ev);
    onChangeEv?.(ev);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(0, 0, "Updated 999");
  });

  it("#1515 also binds input/paste/blur/change for multiline textarea fields", () => {
    const field: FormField = {
      id: "0:1",
      pageIndex: 0,
      annotIndex: 1,
      name: "Notes",
      type: "text",
      multiline: true,
      value: "",
      checked: false,
      options: [],
      readOnly: false,
      rect: { left: 0.1, top: 0.2, width: 0.3, height: 0.1 },
    };
    const rendered = renderFormLayer([field], 0, vi.fn());
    const tpl = findTemplateWithBinding(rendered, "<textarea");
    expect(tpl).not.toBeNull();
    expect(getEventHandler(tpl as TemplateLike, "@input")).toBeTypeOf("function");
    expect(getEventHandler(tpl as TemplateLike, "@paste")).toBeTypeOf("function");
    expect(getEventHandler(tpl as TemplateLike, "@blur")).toBeTypeOf("function");
    expect(getEventHandler(tpl as TemplateLike, "@change")).toBeTypeOf("function");
  });

  it("#1311 syncs clamped coordinate input values on consecutive out-of-range edits", () => {
    const el = new VellumFormBuilderElement();
    const created = el.addFieldOfType("text");
    const rendered = el.render();
    const tpl = findTemplateWithBinding(rendered, 'min="0"');
    expect(tpl).not.toBeNull();
    const onXChange = getEventHandler(tpl as TemplateLike, "@change");
    expect(onXChange).toBeTypeOf("function");

    const fakeXInput = { value: "-1" } as unknown as HTMLInputElement;
    onXChange?.({ target: fakeXInput } as unknown as Event);
    expect(el.controller.getField(created.id)?.rect.left).toBe(0);
    expect(fakeXInput.value).toBe("0");

    fakeXInput.value = "-2";
    onXChange?.({ target: fakeXInput } as unknown as Event);
    expect(el.controller.getField(created.id)?.rect.left).toBe(0);
    expect(fakeXInput.value).toBe("0");

    fakeXInput.value = "0.25";
    onXChange?.({ target: fakeXInput } as unknown as Event);
    expect(el.controller.getField(created.id)?.rect.left).toBe(0.25);
    expect(fakeXInput.value).toBe("0.25");
  });
});
