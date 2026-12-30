import type { FormField } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { VellumFormBuilderElement } from "../src/components/form-builder.js";
import { renderFormLayer } from "../src/components/form-layer.js";

function templateToString(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const tpl = result as { strings?: readonly string[]; values?: readonly unknown[] };
  if (!tpl.strings) return "";
  let out = "";
  for (let i = 0; i < tpl.strings.length; i++) {
    out += tpl.strings[i] ?? "";
    const v = tpl.values?.[i];
    if (Array.isArray(v)) out += v.map(templateToString).join("");
    else if (v && typeof v === "object") out += templateToString(v);
    else if (v !== undefined) out += String(v);
  }
  return out;
}

describe("Batch 5a: FormLayer multiline/password & FormBuilder IDs/reconnect", () => {
  it("#438 renders <textarea> for multiline text fields and <input type='password'> for password fields", () => {
    const fields: FormField[] = [
      {
        id: "0:0",
        pageIndex: 0,
        annotIndex: 0,
        name: "notes",
        type: "text",
        rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.1 },
        value: "line1\nline2",
        checked: false,
        options: [],
        readOnly: false,
        multiline: true,
      },
      {
        id: "0:1",
        pageIndex: 0,
        annotIndex: 1,
        name: "secret",
        type: "text",
        rect: { left: 0.1, top: 0.3, width: 0.3, height: 0.05 },
        value: "s3cr3t",
        checked: false,
        options: [],
        readOnly: false,
        password: true,
      },
    ];
    const html = templateToString(renderFormLayer(fields, 0, vi.fn()));
    expect(html).toContain("<textarea");
    expect(html).toContain("type=password");
  });

  it("#442 keeps imported fields on addFieldOfType and stays subscribed across disconnect/reconnect", () => {
    const el = new VellumFormBuilderElement();
    const superProto = Object.getPrototypeOf(VellumFormBuilderElement.prototype) as {
      connectedCallback: () => void;
      disconnectedCallback: () => void;
    };
    const connSpy = vi.spyOn(superProto, "connectedCallback").mockImplementation(() => {});
    const discSpy = vi.spyOn(superProto, "disconnectedCallback").mockImplementation(() => {});
    try {
      const events: unknown[][] = [];
      el.addEventListener("vellum-form-builder-change", (ev) => {
        events.push((ev as CustomEvent<unknown[]>).detail);
      });

      el.connectedCallback();
      el.controller.fromJson(
        JSON.stringify([
          {
            id: "field-1",
            pageIndex: 0,
            type: "text",
            name: "Saved Name",
            rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
          },
          {
            id: "field-2",
            pageIndex: 0,
            type: "text",
            name: "Saved Mail",
            rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
          },
        ]),
      );
      const added = el.addFieldOfType("text");
      expect(added.id).toBe("field-3");
      expect(el.drafts.map((d) => d.name)).toEqual(["Saved Name", "Saved Mail", "text_3"]);

      // Simulate DOM move: disconnect then reconnect
      el.disconnectedCallback();
      el.connectedCallback();
      const addedAfterMove = el.addFieldOfType("checkbox");
      expect(addedAfterMove.id).toBe("field-4");
      expect(el.drafts).toHaveLength(4);
      expect(events.length).toBeGreaterThanOrEqual(2);
    } finally {
      connSpy.mockRestore();
      discSpy.mockRestore();
    }
  });
});
