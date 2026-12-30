import {
  calibrateScaleFromReference,
  compareMeasurementsToReferenceScale,
  getMessages,
  type MeasurementItem,
} from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import {
  formatScaleBadgeText,
  renderMeasurementShapes,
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

describe("Phase 107-1 — measurement-layer scale badge rounding, i18n, and mismatch status", () => {
  it("#1666 formats rounded scale badge text in both Korean and English", () => {
    const scale = calibrateScaleFromReference({ x: 0, y: 0 }, { x: 100, y: 0 }, 30, "mm");
    expect(String(scale.pixelsPerUnit)).toContain("3.3333333333333335");

    const koBadge = formatScaleBadgeText(scale, "ko");
    expect(koBadge).toBe("축척: 3.33 px / mm");
    expect(koBadge).not.toContain("3.3333333333333335");
    expect(koBadge).not.toContain("Scale:");

    const enBadge = formatScaleBadgeText(scale, "en");
    expect(enBadge).toBe("Scale: 3.33 px / mm");
    expect(enBadge).not.toContain("3.3333333333333335");

    expect(getMessages("ko").ui.measurementOverlayLabel).toBe("측정 오버레이");
    expect(getMessages("en").ui.measurementOverlayLabel).toBe("Measurement Overlay");
  });

  it("#1245 marks mismatched items without altering their original formatted values", () => {
    const items: MeasurementItem[] = [
      {
        id: "m-match",
        pageIndex: 0,
        kind: "distance",
        points: [
          { x: 0, y: 10 },
          { x: 100, y: 10 },
        ],
        scale: { pixelsPerUnit: 10, unit: "mm" },
      },
      {
        id: "m-mismatch",
        pageIndex: 0,
        kind: "area",
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        scale: { pixelsPerUnit: 5, unit: "mm" },
      },
    ];

    const report = compareMeasurementsToReferenceScale(
      items,
      { pixelsPerUnit: 10, unit: "mm" },
      { locale: "ko" },
    );
    const map = new Map(report.items.map((c) => [c.itemId, c]));
    const markup = renderToString(renderMeasurementShapes(items, map));

    expect(markup).toContain("data-scale-status=match");
    expect(markup).toContain("data-scale-status=mismatch");
    // Original stored values preserved verbatim
    expect(markup).toContain("10.00 mm");
    expect(markup).toContain("400.00 mm²");
  });
});

it.each([
  [1.2e30, "1.2e+30"],
  [1.3e100, "1.3e+100"],
  [3.3, "3.3"],
  [100, "100"],
  [0.004, "0.004"],
  [1.2e-10, "1.2e-10"],
])(
  "#4269 preserves fractional precision and the scale exponent (%s)",
  (pixelsPerUnit, expected) => {
    expect(formatScaleBadgeText({ pixelsPerUnit, unit: "mm" }, "en")).toBe(
      `Scale: ${expected} px / mm`,
    );
  },
);
