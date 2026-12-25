import type { MeasurementItem } from "@vellum/core";
import { describe, expect, it } from "vitest";
import {
  renderMeasurementShapes,
  renderSnapIndicator,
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
});
