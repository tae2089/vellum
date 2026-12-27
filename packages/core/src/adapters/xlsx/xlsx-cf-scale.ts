import { evaluateDataBarRatio, type XlsxConditionalRule } from "../office-charts-omml.js";
import type { XlsxConditionalStyle } from "./xlsx-cf-eval.js";

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16) || 0,
    Number.parseInt(clean.slice(2, 4), 16) || 0,
    Number.parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function lerpColor(colors: string[], t: number): string {
  if (colors.length === 0) return "#dbeafe";
  if (colors.length === 1) return colors[0] ?? "#dbeafe";
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (colors.length - 1);
  const idx = Math.min(colors.length - 2, Math.floor(scaled));
  const localT = scaled - idx;
  const [r1, g1, b1] = parseHexRgb(colors[idx] ?? "#ffffff");
  const [r2, g2, b2] = parseHexRgb(colors[idx + 1] ?? "#2563eb");
  const ch = (a: number, b: number) =>
    Math.round(a + (b - a) * localT)
      .toString(16)
      .padStart(2, "0");
  return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
}

function computeMinMax(nums: ReadonlyArray<{ val: number }>): { dataMin: number; dataMax: number } {
  let dataMin = Number.POSITIVE_INFINITY;
  let dataMax = Number.NEGATIVE_INFINITY;
  for (const n of nums) {
    if (n.val < dataMin) dataMin = n.val;
    if (n.val > dataMax) dataMax = n.val;
  }
  return { dataMin, dataMax };
}

/** Applies one colour scale or data bar rule to the numeric cells it covers. */
export function applyScaleOrBar(
  rule: XlsxConditionalRule,
  nums: ReadonlyArray<{ key: string; val: number }>,
  map: Map<string, XlsxConditionalStyle>,
): void {
  const { dataMin, dataMax } = computeMinMax(nums);
  const min = rule.minValue ?? dataMin;
  const max = rule.maxValue ?? dataMax;
  const palette = rule.colors.length ? rule.colors : ["#fecaca", "#fef08a", "#bbf7d0"];
  for (const { key, val } of nums) {
    const prev = map.get(key) ?? {};
    if (rule.type === "colorScale" && !prev.bgColor) {
      prev.bgColor = lerpColor(palette, max > min ? (val - min) / (max - min) : 0.5);
    } else if (rule.type === "dataBar" && !prev.dataBar) {
      prev.dataBar = {
        ratio: evaluateDataBarRatio(val, Math.min(0, min), max),
        color: (rule.colors[0] ?? "#60a5fa").toLowerCase(),
      };
    }
    map.set(key, prev);
  }
}
