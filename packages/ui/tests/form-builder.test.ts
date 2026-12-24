import { describe, expect, it } from "vitest";
import { VellumFormBuilderElement } from "../src/components/form-builder.js";

describe("VellumFormBuilderElement", () => {
  it("adds, selects, updates, and emits change events for form field drafts", () => {
    const el = new VellumFormBuilderElement();
    const counts: number[] = [];
    el.addEventListener("vellum-form-builder-change", (e) => {
      counts.push((e as CustomEvent<unknown[]>).detail.length);
    });

    const f1 = el.addFieldOfType("text");
    const f2 = el.addFieldOfType("select");
    expect(el.drafts).toHaveLength(2);
    expect(el.selectedId).toBe(f2.id);
    expect(f2.options).toEqual(["Option 1", "Option 2"]);

    el.controller.updateField(f1.id, { name: "email", required: true });
    expect(el.drafts.find((d) => d.id === f1.id)?.name).toBe("email");
    el.controller.removeField(f2.id);
    expect(el.drafts).toHaveLength(1);
    expect(counts).toEqual([1, 2, 2, 1]);
  });
});
