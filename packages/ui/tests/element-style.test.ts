import { describe, expect, it, vi } from "vitest";
import { renderAnnotationLayer } from "../src/components/annotation-layer.js";
import { renderSearchHighlightLayer } from "../src/components/search-highlight-layer.js";
import { renderTextLayer } from "../src/components/text-layer.js";
import { elementStyle } from "../src/styles/element-style.js";
import { renderedStyles, styleTarget } from "./element-style-fixture.js";

describe("viewer CSSOM bindings (#1165)", () => {
  it("writes individual properties on first render and drops only stale values", () => {
    const target = styleTarget();
    target.style.setProperty("opacity", "0.8");
    const write = vi.spyOn(target.style, "setProperty");
    const initial = { width: "40px", transform: "rotate(90deg)", background: "white" };
    expect(target.update(elementStyle(initial))).toEqual({ opacity: "0.8", ...initial });
    expect(write).toHaveBeenCalledTimes(3);
    target.update(elementStyle({ ...initial }));
    expect(write).toHaveBeenCalledTimes(3);
    expect(target.update(elementStyle({ width: "80px", background: undefined }))).toEqual({
      opacity: "0.8",
      width: "80px",
    });
    expect(target.update(elementStyle({}))).toEqual({ opacity: "0.8" });
  });

  it("uses the same rotated rectangle for a search result and a highlight", () => {
    const box = { width: 0.25, height: 0.05 };
    const rect = { ...box, left: 0.1, top: 0.2 };
    const search = renderSearchHighlightLayer(
      [{ pageIndex: 0, globalIndex: 0, rects: [rect] }],
      0,
      90,
    );
    const quad = { ...box, x: rect.left, y: rect.top };
    const highlight = renderAnnotationLayer({
      pageWidth: 612,
      pageHeight: 792,
      pageIndex: 0,
      annotations: [
        {
          id: "sample",
          pageIndex: 0,
          rect: quad,
          kind: { type: "highlight", quads: [quad] },
          color: { r: 255, g: 220, b: 0, a: 128 },
          author: null,
          createdAt: null,
        },
      ],
      selectedId: null,
      tool: "select",
      rotation: 90,
      draft: null,
      onSelectAnnotation: vi.fn(),
      onPointerStart: vi.fn(),
      onPointerMove: vi.fn(),
      onPointerEnd: vi.fn(),
    });
    const position = { left: "75.0000%", top: "10.0000%", width: "5.0000%", height: "25.0000%" };
    expect(renderedStyles(search)).toEqual([position]);
    expect(renderedStyles(highlight)).toEqual([
      { ...position, background: "rgba(255, 220, 0, 0.50)" },
    ]);
  });

  it("centers the rotated text layer and clears rotation when returning to zero", () => {
    const content = {
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      fullText: "A",
      spans: [
        {
          text: "A",
          fontSize: 12,
          charStart: 0,
          charEnd: 1,
          rect: { left: 0.1, top: 0.2, width: 0.02, height: 0.03 },
        },
      ],
    };
    const target = styleTarget();
    function rotate(rotation: 90 | 0) {
      const layer = renderTextLayer(content, 1.5, rotation);
      if (typeof layer === "symbol") throw new Error("Missing text layer");
      return target.update(layer.values[1]);
    }
    expect(rotate(90)).toEqual({
      width: "900px",
      height: "1200px",
      inset: "50% auto auto 50%",
      transform: "translate(-50%, -50%) rotate(90deg)",
    });
    expect(rotate(0)).toEqual({});
  });
});
