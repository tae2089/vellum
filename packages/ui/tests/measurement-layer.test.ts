import type { MeasurementItem } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  clientPointToSvgViewBox,
  renderMeasurementShapes,
  renderSnapIndicator,
  VellumMeasurementLayerElement,
} from "../src/components/measurement-layer.js";

function renderToString(tpl: unknown): string {
  if (Array.isArray(tpl)) return tpl.map(renderToString).join("");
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

describe("measurement-layer", () => {
  it("shows the coordinates used by the snap marker in Korean and English #4275", () => {
    const layer = new VellumMeasurementLayerElement();
    const badge = () => renderToString(layer.render());

    layer.snapPreview = { kind: "endpoint", x: 10.1, y: 20.1, distance: 0 };
    expect(badge()).toContain("Endpoint (10.1, 20.1)");

    layer.snapPreview = { ...layer.snapPreview, x: 10.4, y: 20.4 };
    expect(badge()).toContain("Endpoint (10.4, 20.4)");

    layer.locale = "ko";
    layer.snapPreview = { ...layer.snapPreview, x: -10.125, y: 20 };
    expect(badge()).toContain("끝점 (-10.125, 20)");
  });

  it("renders SVG polylines, area polygons, and formatted unit labels", () => {
    const items: MeasurementItem[] = [
      {
        id: "m-dist",
        pageIndex: 0,
        kind: "distance",
        points: [
          { x: 10, y: 10 },
          { x: 110, y: 10 },
        ],
        scale: { pixelsPerUnit: 10, unit: "cm" },
      },
      {
        id: "m-area",
        pageIndex: 0,
        kind: "area",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 50 },
          { x: 0, y: 50 },
        ],
        scale: { pixelsPerUnit: 10, unit: "m" },
      },
    ];

    const markup = renderToString(renderMeasurementShapes(items));
    expect(markup).toContain("<polyline");
    expect(markup).toContain("10.00 cm");
    expect(markup).toContain("<polygon");
    expect(markup).toContain("50.00 m²");
  });

  it("renders localized CAD snap crosshair indicator for endpoint, midpoint, and intersection", () => {
    const endKo = renderToString(
      renderSnapIndicator({ kind: "endpoint", x: 100, y: 120, distance: 1 }, "ko"),
    );
    expect(endKo).toContain("data-snap-kind=endpoint");
    expect(endKo).toContain("끝점");
    const intEn = renderToString(
      renderSnapIndicator({ kind: "intersection", x: 50, y: 50, distance: 0 }, "en"),
    );
    expect(intEn).toContain("data-snap-kind=intersection");
    expect(intEn).toContain("Intersection");
  });

  it("#1367 maps pointer coordinates through SVG meet letterboxing in wide and tall viewports", () => {
    // Wide: 1000x400 displaying 600x400 viewBox -> 200px horizontal letterbox each side
    const wideRect = { left: 0, top: 0, width: 1000, height: 400 };
    expect(clientPointToSvgViewBox(300, 200, wideRect, 600, 400)).toEqual({ x: 100, y: 200 });
    expect(clientPointToSvgViewBox(200, 0, wideRect, 600, 400)).toEqual({ x: 0, y: 0 });
    // Tall: 600x800 displaying 600x400 viewBox -> 200px vertical letterbox top/bottom
    const tallRect = { left: 10, top: 20, width: 600, height: 800 };
    expect(clientPointToSvgViewBox(110, 420, tallRect, 600, 400)).toEqual({ x: 100, y: 200 });
  });
});
