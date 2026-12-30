import { enMessages, koMessages } from "@vellum-sdk/core";
import type { TemplateResult } from "lit";
import { isDirectiveResult, isTemplateResult } from "lit/directive-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { VellumLayerPanelElement } from "../src/components/layer-panel.js";
import { VellumToolsHubElement } from "../src/components/tools-hub-panel.js";
import { VellumViewerElement } from "../src/vellum-viewer.js";

const layer = { id: "ocg-4", name: "Grid", objNum: 4, visible: false };

function templates(value: unknown): TemplateResult[] {
  if (Array.isArray(value)) return value.flatMap(templates);
  if (isTemplateResult(value)) return [value, ...value.values.flatMap(templates)];
  if (isDirectiveResult(value)) return templates((value as { values: unknown[] }).values);
  return [];
}

function binding(view: TemplateResult, property: string) {
  for (const template of templates(view)) {
    const index = template.strings.findIndex((part) => part.endsWith(`${property}=`));
    if (index >= 0) return template.values[index];
  }
  throw new Error(`Missing ${property} binding`);
}

describe("PDF layer count warning (#1487)", () => {
  it.each([koMessages.ui, enMessages.ui])(
    "replaces the empty or partial list with one status in locale %#",
    (ui) => {
      const panel = new VellumLayerPanelElement();
      panel.messages = ui;
      panel.limitExceeded = true;
      for (const rows of [[], [layer]]) {
        panel.layers = rows;
        const result = templates(panel.render());
        expect(result).toHaveLength(1);
        expect(result[0].strings.join("")).toContain('role="status"');
        expect(result[0].strings.join("")).not.toMatch(/button|checkbox|layer-list/);
        expect(result[0].values).toEqual([ui.layerCountLimit]);
        expect(ui.layerCountLimit).toContain("256");
      }
      panel.limitExceeded = false;
      const restored = templates(panel.render());
      expect(restored.flatMap((item) => item.values)).toContain(ui.hiddenLayersNotice);
      expect(restored.flatMap((item) => item.values)).toContain(layer.name);
      const markup = restored.flatMap((item) => item.strings).join("");
      expect(markup).toContain('data-action="show-all"');
      expect(markup).toContain('data-action="hide-all"');
      expect(markup).toContain('type="checkbox"');
      panel.layers = [];
      expect(templates(panel.render()).flatMap((item) => item.values)).toContain(ui.noLayers);
    },
  );

  it("propagates the limit to the active tools tab and clears it with the document", () => {
    const viewer = new VellumViewerElement();
    viewer.initEngine();
    try {
      const hub = new VellumToolsHubElement();
      hub.open = true;
      const flag = () => {
        hub.layerLimitExceeded = binding(viewer.render(), ".layerLimitExceeded") as boolean;
        return binding((hub as unknown as { render(): TemplateResult }).render(), ".limitExceeded");
      };
      expect(flag()).toBe(false);
      const staleHide = binding(viewer.render(), "@layer-hide-all") as () => void;
      const setVisibility = vi
        .spyOn(viewer.getEngine(), "setLayerVisibility")
        .mockResolvedValue(undefined);
      viewer.pdfLayerLimitExceeded = true;
      expect(flag()).toBe(true);
      staleHide();
      expect(setVisibility).not.toHaveBeenCalled();
      viewer.clearDocument();
      expect(flag()).toBe(false);
    } finally {
      viewer.getEngine().dispose();
    }
  });
});
