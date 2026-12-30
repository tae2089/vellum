import { enMessages, FormBuilderController, koMessages } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { VellumFormBuilderElement } from "../src/components/form-builder.js";
import {
  formatFieldTypeLabel,
  formatOptionsText,
  getListItemTabIndex,
  handleFieldListKeydown,
  parseOptionsText,
} from "../src/components/form-builder-helpers.js";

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

function getHandler(tpl: TemplateLike, attr: string): ((e: Event) => void) | undefined {
  for (let i = 0; i < tpl.strings.length - 1; i++) {
    const s = tpl.strings[i] ?? "";
    if (new RegExp(`${attr}\\s*=\\s*$`).test(s) && typeof tpl.values[i] === "function") {
      return tpl.values[i] as (e: Event) => void;
    }
  }
  return undefined;
}

function getPropValue(tpl: TemplateLike, prop: string): unknown {
  for (let i = 0; i < tpl.strings.length - 1; i++) {
    const s = tpl.strings[i] ?? "";
    if (new RegExp(`\\.${prop}\\s*=\\s*$`).test(s)) return tpl.values[i];
  }
  return undefined;
}

function requireField(field: ReturnType<VellumFormBuilderElement["addFieldOfType"]>) {
  expect(field).not.toBeNull();
  if (!field) throw new Error("Expected field draft to be created");
  return field;
}

describe("Phase 91-3 UI: layout (#1526), raw options (#1369), keyboard nav (#1356), labels (#1240)", () => {
  it("#1526 reuses open middle slot after deletion and warns when page is full", () => {
    const el = new VellumFormBuilderElement();
    const f1 = requireField(el.addFieldOfType("text"));
    const f2 = requireField(el.addFieldOfType("text"));
    const f3 = requireField(el.addFieldOfType("text"));
    expect(f1.rect.top).toBe(0.1);
    expect(f2.rect.top).toBe(0.18);
    expect(f3.rect.top).toBe(0.26);

    el.controller.removeField(f2.id);
    const f4 = requireField(el.addFieldOfType("text"));
    expect(FormBuilderController.rectsOverlap(f3.rect, f4.rect)).toBe(false);
    expect(f4.rect).toEqual({ left: 0.1, top: 0.18, width: 0.3, height: 0.05 });

    // Multi-type repro: 5 fields, delete 2nd, add select -> must not overlap any existing field.
    el.addFieldOfType("checkbox");
    el.addFieldOfType("radio");
    el.controller.removeField(f4.id);
    const sel = requireField(el.addFieldOfType("select"));
    for (const other of el.drafts) {
      if (other.id === sel.id) continue;
      expect(FormBuilderController.rectsOverlap(other.rect, sel.rect)).toBe(false);
    }

    // Separate pageIndex starts cleanly at top-left.
    el.pageIndex = 1;
    const onPage2 = requireField(el.addFieldOfType("text"));
    expect(onPage2.pageIndex).toBe(1);
    expect(onPage2.rect).toEqual({ left: 0.1, top: 0.1, width: 0.3, height: 0.05 });

    // Full page blocks overlapping insertion and shows warning message.
    el.controller.addField({
      id: "blocker",
      pageIndex: 2,
      type: "text",
      name: "blocker",
      rect: { left: 0, top: 0, width: 1, height: 1 },
    });
    el.pageIndex = 2;
    const blocked = el.addFieldOfType("text");
    expect(blocked).toBeNull();
    expect(el.layoutWarning).toContain("3");
  });

  it("#1369 keeps raw comma text during backspacing and retyping, normalizing only on commit", () => {
    const el = new VellumFormBuilderElement();
    const sel = requireField(el.addFieldOfType("select"));
    const findOptionsTpl = () => {
      const rendered = (el as unknown as { render: () => unknown }).render();
      const tpl = findTemplateWithBinding(rendered, 'data-field-prop="options"');
      expect(tpl).not.toBeNull();
      return tpl as TemplateLike;
    };

    const fakeInput = {
      value: "Option 1, Option 2",
      setCustomValidity: vi.fn(),
    } as unknown as HTMLInputElement;
    // Simulate backspacing "Option 2" character by character down to "Option 1, ".
    const steps = [
      "Option 1, Option ",
      "Option 1, Option",
      "Option 1, Optio",
      "Option 1, Opti",
      "Option 1, Opt",
      "Option 1, Op",
      "Option 1, O",
      "Option 1, ",
    ];
    for (const raw of steps) {
      fakeInput.value = raw;
      const tpl = findOptionsTpl();
      getHandler(tpl, "@input")?.({ target: fakeInput } as unknown as Event);
      expect(getPropValue(findOptionsTpl(), "value")).toBe(raw);
    }

    // Continue typing "Cherry" with extra spaces and duplicate comma.
    fakeInput.value = "Option 1, ,  Cherry  ";
    getHandler(findOptionsTpl(), "@input")?.({ target: fakeInput } as unknown as Event);
    expect(getPropValue(findOptionsTpl(), "value")).toBe("Option 1, ,  Cherry  ");

    // Commit via blur -> normalizes input value and stored array.
    getHandler(findOptionsTpl(), "@blur")?.({ target: fakeInput } as unknown as Event);
    expect(fakeInput.value).toBe("Option 1, Cherry");
    expect(el.controller.getField(sel.id)?.options).toEqual(["Option 1", "Cherry"]);
    expect(parseOptionsText(" A , , B ")).toEqual(["A", "B"]);
  });

  it("#4097 parses quoted commas and embedded quotes as part of an option", () => {
    expect(parseOptionsText(String.raw`"서울, KR", "Busan \"Central\"", Tokyo`)).toEqual([
      "서울, KR",
      'Busan "Central"',
      "Tokyo",
    ]);
    const options = ["서울, KR", 'Busan "Central"', "", " padded ", "line\r\nbreak", "Tokyo"];
    expect(parseOptionsText(formatOptionsText(options))).toEqual(options);
    expect(parseOptionsText('"unfinished, Tokyo')).toBeNull();
    expect(parseOptionsText('"complete"junk, Tokyo')).toBeNull();
  });

  it("#4097 Escape cancels draft options without applying them", () => {
    const el = new VellumFormBuilderElement();
    const field = requireField(el.addFieldOfType("select"));
    const optionsTemplate = () =>
      findTemplateWithBinding(
        (el as unknown as { render: () => unknown }).render(),
        'data-field-prop="options"',
      ) as TemplateLike;
    const input = {
      value: "New option",
      setCustomValidity: vi.fn(),
    } as unknown as HTMLInputElement;
    getHandler(optionsTemplate(), "@input")?.({ target: input } as unknown as Event);
    expect(el.controller.getField(field.id)?.options).toEqual(["Option 1", "Option 2"]);
    getHandler(
      optionsTemplate(),
      "@keydown",
    )?.({
      key: "Escape",
      target: input,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(input.value).toBe("Option 1, Option 2");
    expect(el.controller.getField(field.id)?.options).toEqual(["Option 1", "Option 2"]);
  });

  it("#1356 supports roving tabindex and Arrow/Home/End/Enter/Space keyboard selection", () => {
    const drafts = [
      {
        id: "field-1",
        pageIndex: 0,
        type: "text" as const,
        name: "first",
        rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.05 },
      },
      {
        id: "field-2",
        pageIndex: 0,
        type: "checkbox" as const,
        name: "second",
        rect: { left: 0.1, top: 0.18, width: 0.3, height: 0.05 },
      },
      {
        id: "field-3",
        pageIndex: 0,
        type: "signature" as const,
        name: "third",
        rect: { left: 0.1, top: 0.26, width: 0.3, height: 0.05 },
      },
    ];
    expect(getListItemTabIndex("field-1", 0, "field-2", drafts)).toBe(-1);
    expect(getListItemTabIndex("field-2", 1, "field-2", drafts)).toBe(0);
    expect(getListItemTabIndex("field-1", 0, null, drafts)).toBe(0);

    const focused: number[] = [];
    const fakeRoot = {
      querySelectorAll: () =>
        drafts.map((_, i) => ({
          focus: () => focused.push(i),
        })),
    } as unknown as ShadowRoot;
    const onSelect = vi.fn();

    const makeKey = (key: string, isComposing = false) =>
      ({ key, isComposing, preventDefault: vi.fn() }) as unknown as KeyboardEvent;

    handleFieldListKeydown(makeKey("ArrowUp"), drafts, 1, fakeRoot, onSelect);
    expect(onSelect).toHaveBeenLastCalledWith("field-1");
    expect(focused).toEqual([0]);

    handleFieldListKeydown(makeKey("End"), drafts, 0, fakeRoot, onSelect);
    expect(onSelect).toHaveBeenLastCalledWith("field-3");
    expect(focused).toEqual([0, 2]);

    handleFieldListKeydown(makeKey("Home"), drafts, 2, fakeRoot, onSelect);
    expect(onSelect).toHaveBeenLastCalledWith("field-1");

    handleFieldListKeydown(makeKey("Enter"), drafts, 1, fakeRoot, onSelect);
    expect(onSelect).toHaveBeenLastCalledWith("field-2");

    handleFieldListKeydown(makeKey("ArrowDown", true), drafts, 0, fakeRoot, onSelect);
    expect(onSelect).toHaveBeenCalledTimes(4);
  });

  it("#1240 formats localized field types in ko and en", () => {
    expect(formatFieldTypeLabel("text", koMessages.ui)).toBe("텍스트");
    expect(formatFieldTypeLabel("checkbox", koMessages.ui)).toBe("체크박스");
    expect(formatFieldTypeLabel("radio", koMessages.ui)).toBe("라디오 버튼");
    expect(formatFieldTypeLabel("select", koMessages.ui)).toBe("선택 목록");
    expect(formatFieldTypeLabel("signature", koMessages.ui)).toBe("서명");

    expect(formatFieldTypeLabel("text", enMessages.ui)).toBe("text");
    expect(formatFieldTypeLabel("checkbox", enMessages.ui)).toBe("checkbox");
    expect(formatFieldTypeLabel("radio", enMessages.ui)).toBe("radio");
    expect(formatFieldTypeLabel("select", enMessages.ui)).toBe("select");
    expect(formatFieldTypeLabel("signature", enMessages.ui)).toBe("signature");
  });
});
