import { evaluateDataBarRatio, renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { parseCellRef } from "./xlsx-parser.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxSheet } from "./xlsx-types.js";

export interface XlsxConditionalStyle {
  bgColor?: string;
  dataBar?: { ratio: number; color: string };
}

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

function expandSqrefCells(sqref: string): string[] {
  const keys: string[] = [];
  for (const part of sqref.trim().split(/\s+/)) {
    if (!part) continue;
    const [a, b] = part.split(":");
    const start = parseCellRef(a ?? "");
    const end = b ? parseCellRef(b) : start;
    const r0 = Math.min(start.row, end.row);
    const r1 = Math.max(start.row, end.row);
    const c0 = Math.min(start.col, end.col);
    const c1 = Math.max(start.col, end.col);
    if ((r1 - r0 + 1) * (c1 - c0 + 1) > 10_000) continue;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) keys.push(`${r}:${c}`);
    }
  }
  return keys;
}

function applyRuleToMap(
  sheet: XlsxSheet,
  rule: NonNullable<XlsxSheet["conditionalRules"]>[number],
  map: Map<string, XlsxConditionalStyle>,
): void {
  const nums: Array<{ key: string; val: number }> = [];
  for (const key of expandSqrefCells(rule.sqref)) {
    const cell = sheet.cells.get(key);
    if (cell?.rawType !== "n") continue;
    const val = Number.parseFloat(cell.value.replace(/[,$₩€£¥%]/g, ""));
    if (Number.isFinite(val)) nums.push({ key, val });
  }
  if (nums.length === 0) return;
  const min = Math.min(...nums.map((n) => n.val));
  const max = Math.max(...nums.map((n) => n.val));
  const palette = rule.colors.length ? rule.colors : ["#fecaca", "#fef08a", "#bbf7d0"];
  for (const { key, val } of nums) {
    const prev = map.get(key) ?? {};
    if (rule.type === "colorScale") {
      prev.bgColor = lerpColor(palette, max > min ? (val - min) / (max - min) : 0.5);
    } else if (rule.type === "dataBar") {
      prev.dataBar = {
        ratio: evaluateDataBarRatio(val, Math.min(0, min), max),
        color: (rule.colors[0] ?? "#60a5fa").toLowerCase(),
      };
    }
    map.set(key, prev);
  }
}

/** Evaluates XLSX `colorScale` and `dataBar` conditional formatting rules into per-cell styles. (#522) */
export function buildConditionalFillMap(sheet: XlsxSheet): Map<string, XlsxConditionalStyle> {
  const map = new Map<string, XlsxConditionalStyle>();
  for (const rule of sheet.conditionalRules ?? []) applyRuleToMap(sheet, rule, map);
  return map;
}

/** Picks a readable foreground color against dark backgrounds when font color is omitted. (#580) */
export function resolveContrastingTextColor(
  cellColor: string | undefined,
  bgColor: string | undefined,
): string {
  if (cellColor) return cellColor;
  if (!bgColor || !/^#[0-9a-fA-F]{6}$/.test(bgColor)) return "#0f172a";
  const [r, g, b] = parseHexRgb(bgColor);
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return lum < 0.35 ? "#ffffff" : "#0f172a";
}

function resolveChartBounds(
  chart: NonNullable<XlsxSheet["charts"]>[number],
  layout: XlsxGridLayout,
): { x: number; y: number; width: number; height: number } | null {
  if (chart.toRow < layout.rowStart || chart.fromRow >= layout.rowEnd) return null;
  const fromC = Math.min(chart.fromCol, Math.max(0, layout.colXs.length - 1));
  const toC = Math.min(chart.toCol, Math.max(0, layout.colXs.length - 1));
  const fromR = Math.max(0, chart.fromRow - layout.rowStart);
  const toR = Math.min(layout.rowYs.length - 1, chart.toRow - layout.rowStart);
  const x = layout.colXs[fromC] ?? 42;
  const y = layout.rowYs[fromR] ?? 60;
  const endX = (layout.colXs[toC] ?? x + 104) + (layout.colWidths[toC] ?? 104);
  const endY = (layout.rowYs[toR] ?? y + 26) + (layout.rowHeights[toR] ?? 26);
  return {
    x,
    y,
    width: Math.max(120, endX - x),
    height: Math.max(80, endY - y),
  };
}

export function computeXlsxOverflowWidth(
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  r: number,
  c: number,
  baseW: number,
  defaultColW: number,
): number {
  let w = baseW;
  for (let nc = c + 1; nc < layout.colWidths.length; nc++) {
    const nKey = `${r}:${nc}`;
    if (layout.hiddenCells.has(nKey) || layout.mergeByOrigin.has(nKey)) break;
    if (sheet.cells.get(nKey)?.value) break;
    w += layout.colWidths[nc] ?? defaultColW;
  }
  return w;
}

/** Draws anchored XLSX charts (or explicit unavailable placeholders) onto the sheet canvas. (#522) */
export function drawSheetCharts(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
): void {
  for (const item of sheet.charts ?? []) {
    const bounds = resolveChartBounds(item, layout);
    if (!bounds) continue;
    if (item.chart) {
      renderOoxmlChartToCanvas(ctx, item.chart, bounds);
      continue;
    }
    ctx.save();
    ctx.fillStyle = "#f1f5f9";
    ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1;
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([4, 3]);
    ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
    if (typeof ctx.setLineDash === "function") ctx.setLineDash([]);
    ctx.fillStyle = "#475569";
    ctx.font = "400 11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `[${item.fallbackLabel ?? "Chart unavailable"}]`,
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    ctx.restore();
  }
}
