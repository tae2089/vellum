import { enMessages, koMessages, type PdfLayer } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { renderLayerList } from "../src/components/layer-panel.js";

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

describe("layer-panel", () => {
  it.each([koMessages, enMessages])("describes only lists with hidden layers (%#)", ({ ui }) => {
    const layer = { id: "ocg-2", name: "Grid", visible: true, objNum: 2 };
    const hidden = { id: "ocg-3", name: "Overlay", visible: false, objNum: 3 };
    const render = (layers: PdfLayer[]) => renderToString(renderLayerList(layers, () => {}, ui));
    for (const layers of [[], [layer]]) {
      expect(render(layers)).not.toContain(ui.hiddenLayersNotice);
    }
    for (const layers of [[hidden], [layer, hidden]]) {
      const html = render(layers);
      expect(html).toContain(`role="status">${ui.hiddenLayersNotice}</p>`);
      expect(html).toContain("aria-describedby=layer-notice");
    }
  });

  it("renders empty state when no OCG layers exist", () => {
    expect(renderToString(renderLayerList([], () => undefined))).toContain("No layers found");
  });

  it("renders OCG layer items with ids and names", () => {
    const layers: PdfLayer[] = [
      { id: "ocg-2", name: "Grid", visible: true, objNum: 2 },
      { id: "ocg-3", name: "Annotations", visible: false, objNum: 3 },
    ];
    const html = renderToString(renderLayerList(layers, () => undefined));
    expect(html).toContain("ocg-2");
    expect(html).toContain("Grid");
    expect(html).toContain("Annotations");
  });
});
