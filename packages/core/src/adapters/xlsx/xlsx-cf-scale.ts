import { evaluateDataBarRatio, type XlsxConditionalRule } from "../office-charts-omml.js";
import type { XlsxConditionalStyle } from "./xlsx-cf-eval.js";
import { evaluateCfNumericFormula } from "./xlsx-cf-formula.js";
import type { XlsxCfThreshold, XlsxDetailedRule, XlsxScaleDetails } from "./xlsx-cf-rules.js";
import { layoutXlsxDataBar } from "./xlsx-data-bar.js";
import type { XlsxSheet } from "./xlsx-types.js";

const DEFAULT_BAR_COLOR = "#60a5fa";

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

/** Value at `percent` of the way through the sorted numbers, interpolated like PERCENTILE.INC. */
function percentile(sorted: readonly number[], percent: number): number {
  const at = (Math.max(0, Math.min(100, percent)) / 100) * (sorted.length - 1);
  const low = sorted[Math.floor(at)] ?? 0;
  const high = sorted[Math.ceil(at)] ?? low;
  return low + (high - low) * (at - Math.floor(at));
}

/** Turns `<cfvo>` entries into numbers. One that cannot be evaluated falls back to its position. */
function resolveThresholds(
  sheet: XlsxSheet,
  thresholds: readonly XlsxCfThreshold[],
  nums: ReadonlyArray<{ val: number }>,
): number[] {
  const { dataMin, dataMax } = computeMinMax(nums);
  let sorted: number[] | undefined;
  const operand = (text: string): number | null => {
    if (text === "") return null;
    const literal = Number(text);
    return Number.isFinite(literal) ? literal : evaluateCfNumericFormula(text, sheet, 0, 0, 0, 0);
  };
  return thresholds.map(({ type, value }, i) => {
    if (type === "min") return dataMin;
    if (type === "max") return dataMax;
    if (type === "autoMin") return Math.min(0, dataMin);
    if (type === "autoMax") return Math.max(0, dataMax);
    const n = operand(value);
    if (n === null) return dataMin + ((dataMax - dataMin) * i) / Math.max(1, thresholds.length - 1);
    if (type === "percent") return dataMin + ((dataMax - dataMin) * n) / 100;
    if (type !== "percentile") return n;
    sorted ??= nums.map(({ val }) => val).sort((a, b) => a - b);
    return percentile(sorted, n);
  });
}

/** Position of `val` among the colour stops, as the `[0, 1]` input of {@link lerpColor}. */
function scalePosition(stops: readonly number[], val: number): number {
  const last = stops.length - 1;
  const first = stops[0] ?? 0;
  if (first === stops[last]) return 0.5;
  if (val <= first) return 0;
  for (let i = 1; i <= last; i++) {
    const low = stops[i - 1] ?? 0;
    const high = stops[i] ?? 0;
    if (val <= high) return (i - 1 + (high > low ? (val - low) / (high - low) : 1)) / last;
  }
  return 1;
}

type RuleEvaluator = (val: number) => Pick<XlsxConditionalStyle, "bgColor" | "dataBar">;

/** Rules without readable thresholds spread their colours or bars over the range of the data. */
function plainEvaluator(
  rule: XlsxConditionalRule,
  nums: ReadonlyArray<{ val: number }>,
): RuleEvaluator {
  const { dataMin, dataMax } = computeMinMax(nums);
  const min = rule.minValue ?? dataMin;
  const max = rule.maxValue ?? dataMax;
  const palette = rule.colors.length ? rule.colors : ["#fecaca", "#fef08a", "#bbf7d0"];
  if (rule.type === "colorScale") {
    return (val) => ({ bgColor: lerpColor(palette, max > min ? (val - min) / (max - min) : 0.5) });
  }
  const color = (rule.colors[0] ?? DEFAULT_BAR_COLOR).toLowerCase();
  return (val) => ({
    dataBar: { ratio: evaluateDataBarRatio(val, Math.min(0, min), max), color },
  });
}

function detailedEvaluator(
  sheet: XlsxSheet,
  details: XlsxScaleDetails,
  nums: ReadonlyArray<{ val: number }>,
): RuleEvaluator {
  const stops = resolveThresholds(sheet, details.thresholds, nums);
  const { bar } = details;
  if (!bar) return (val) => ({ bgColor: lerpColor(details.colors, scalePosition(stops, val)) });
  const ends = { min: stops[0] ?? 0, max: stops.at(-1) ?? 0 };
  const color = details.colors[0] ?? DEFAULT_BAR_COLOR;
  return (val) => ({
    dataBar: layoutXlsxDataBar(val, ends, color, bar, sheet.rightToLeft === true),
  });
}

function hasUsableDetails(details: XlsxScaleDetails | undefined): details is XlsxScaleDetails {
  if (!details || details.thresholds.length < 2) return false;
  return details.bar !== undefined || details.colors.length === details.thresholds.length;
}

/** Applies one colour scale or data bar rule to the numeric cells it covers. */
export function applyScaleOrBar(
  sheet: XlsxSheet,
  rule: XlsxDetailedRule,
  nums: ReadonlyArray<{ key: string; val: number }>,
  map: Map<string, XlsxConditionalStyle>,
): void {
  const evaluate = hasUsableDetails(rule.details)
    ? detailedEvaluator(sheet, rule.details, nums)
    : plainEvaluator(rule, nums);
  for (const { key, val } of nums) {
    // Rules run in priority order, so what an earlier rule set stays.
    map.set(key, { ...evaluate(val), ...map.get(key) });
  }
}
