import type { FormField, PageLink, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderFormLayer, rotateNormalizedRect } from "../src/components/form-layer.js";
import { isSafeExternalUri, renderLinkLayer } from "../src/components/link-layer.js";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";

function renderToString(tpl: unknown): string {
  if (!tpl || typeof tpl !== "object" || !("strings" in tpl) || !("values" in tpl)) return "";
  const { strings, values } = tpl as { strings: readonly string[]; values: unknown[] };
  let out = "";
  for (let i = 0; i < strings.length; i++) {
    out += strings[i] ?? "";
    const val = values[i];
    if (Array.isArray(val)) out += val.map(renderToString).join("");
    else if (val && typeof val === "object" && "strings" in val) out += renderToString(val);
    else if (val !== undefined && val !== null && typeof val !== "symbol") out += String(val);
  }
  return out;
}

describe("Batch 10 form & link layers (#553, #554)", () => {
  it("#554 rotates normalized rects accurately across 0/90/180/270 and keeps overlays visible", () => {
    const r = { left: 0.1, top: 0.2, width: 0.3, height: 0.1 };
    expect(rotateNormalizedRect(r, 0)).toEqual(r);
    const r90 = rotateNormalizedRect(r, 90);
    expect(r90.left).toBeCloseTo(0.7, 6);
    expect(r90.top).toBeCloseTo(0.1, 6);
    expect(r90.width).toBeCloseTo(0.1, 6);
    expect(r90.height).toBeCloseTo(0.3, 6);
    const r180 = rotateNormalizedRect(r, 180);
    expect(r180.left).toBeCloseTo(0.6, 6);
    expect(r180.top).toBeCloseTo(0.7, 6);
    expect(r180.width).toBeCloseTo(0.3, 6);
    expect(r180.height).toBeCloseTo(0.1, 6);
    const r270 = rotateNormalizedRect(r, 270);
    expect(r270.left).toBeCloseTo(0.2, 6);
    expect(r270.top).toBeCloseTo(0.6, 6);
    expect(r270.width).toBeCloseTo(0.1, 6);
    expect(r270.height).toBeCloseTo(0.3, 6);

    const field: FormField = {
      id: "0:0",
      pageIndex: 0,
      annotIndex: 0,
      name: "email",
      type: "text",
      rect: r,
      value: "a@b.com",
      checked: false,
      options: [],
      readOnly: false,
    };
    const links: PageLink[] = [
      { id: "l1", pageIndex: 0, rect: r, uri: "https://example.com", destPageIndex: null },
      { id: "l2", pageIndex: 0, rect: r, uri: "mailto:hi@example.com", destPageIndex: null },
      { id: "l3", pageIndex: 0, rect: r, uri: "tel:+821012345678", destPageIndex: null },
      { id: "l4", pageIndex: 0, rect: r, uri: "javascript:alert(1)", destPageIndex: null },
    ];

    expect(isSafeExternalUri("https://example.com")).toBe(true);
    expect(isSafeExternalUri("mailto:hi@example.com")).toBe(true);
    expect(isSafeExternalUri("tel:+821012345678")).toBe(true);
    expect(isSafeExternalUri("javascript:alert(1)")).toBe(false);

    for (const rot of [0, 90, 180, 270] as const) {
      expect(renderToString(renderFormLayer([field], rot, () => undefined))).toContain(
        "form-field-input",
      );
      const linkHtml = renderToString(renderLinkLayer(links, rot, () => undefined));
      expect(linkHtml).toContain("https://example.com");
      expect(linkHtml).toContain("mailto:hi@example.com");
      expect(linkHtml).toContain("tel:+821012345678");
      expect(linkHtml).not.toContain("javascript:");
    }
  });

  it("#553 enforces radio group exclusion and mirrors same-name fields across pages", () => {
    const ctrl = new ViewportRenderController();
    const r = { left: 0, top: 0, width: 0.1, height: 0.1 };
    const p0: FormField[] = [
      {
        id: "0:0",
        pageIndex: 0,
        annotIndex: 0,
        name: "choice",
        type: "radio",
        rect: r,
        value: "A",
        checked: true,
        options: [],
        readOnly: false,
      },
      {
        id: "0:1",
        pageIndex: 0,
        annotIndex: 1,
        name: "choice",
        type: "radio",
        rect: r,
        value: "B",
        checked: false,
        options: [],
        readOnly: false,
      },
      {
        id: "0:2",
        pageIndex: 0,
        annotIndex: 2,
        name: "shared",
        type: "text",
        rect: r,
        value: "old",
        checked: false,
        options: [],
        readOnly: false,
      },
    ];
    const p1: FormField[] = [
      {
        id: "1:0",
        pageIndex: 1,
        annotIndex: 0,
        name: "shared",
        type: "text",
        rect: r,
        value: "old",
        checked: false,
        options: [],
        readOnly: false,
      },
    ];
    ctrl.pageFormFields.set(0, p0);
    ctrl.pageFormFields.set(1, p1);
    const engine = {
      setFormFieldValue: vi.fn(async () => true),
    } as unknown as VellumEngine;
    const onUpdated = vi.fn();

    ctrl.updateFormField(0, 1, true, engine, () => undefined, onUpdated);
    expect(p0[0]?.checked).toBe(false);
    expect(p0[1]?.checked).toBe(true);

    ctrl.updateFormField(0, 2, "new", engine, () => undefined, onUpdated);
    expect(p0[2]?.value).toBe("new");
    expect(p1[0]?.value).toBe("new");
    expect(onUpdated).toHaveBeenCalledTimes(2);
  });
});
