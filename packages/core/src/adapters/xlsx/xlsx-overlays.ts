import { evaluateDataBarRatio, renderOoxmlChartToCanvas } from "../office-charts-omml.js";
import { decodeOfficeImageBitmap, drawMissingImagePlaceholder } from "../office-image-bitmap.js";
import { parseCellRef } from "./xlsx-parser.js";
import type { XlsxGridLayout } from "./xlsx-renderer.js";
import type { XlsxCell, XlsxDxfStyle, XlsxSheet } from "./xlsx-types.js";

export interface XlsxConditionalStyle {
  bgColor?: string;
  textColor?: string;
  bold?: boolean;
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

function getNumericCellValue(cell: XlsxCell | undefined): number | null {
  if (cell?.rawType !== "n") return null;
  if (cell.rawNumericValue !== undefined && Number.isFinite(cell.rawNumericValue)) {
    return cell.rawNumericValue;
  }
  const val = Number.parseFloat(cell.value.replace(/[,$₩€£¥%]/g, ""));
  return Number.isFinite(val) ? val : null;
}

function evaluateCellIs(operator: string, val: number, formulas: string[]): boolean {
  const f0 = Number.parseFloat((formulas[0] ?? "").trim());
  const f1 = Number.parseFloat((formulas[1] ?? "").trim());
  if (!Number.isFinite(f0)) return false;
  switch (operator) {
    case "greaterThan":
      return val > f0;
    case "greaterThanOrEqual":
      return val >= f0;
    case "lessThan":
      return val < f0;
    case "lessThanOrEqual":
      return val <= f0;
    case "equal":
      return val === f0;
    case "notEqual":
      return val !== f0;
    case "between":
      return Number.isFinite(f1) && val >= Math.min(f0, f1) && val <= Math.max(f0, f1);
    case "notBetween":
      return Number.isFinite(f1) && (val < Math.min(f0, f1) || val > Math.max(f0, f1));
    default:
      return false;
  }
}

function applyDxfStyle(
  map: Map<string, XlsxConditionalStyle>,
  key: string,
  dxf: XlsxDxfStyle | undefined,
): void {
  if (!dxf) return;
  const prev = map.get(key) ?? {};
  if (dxf.fill) prev.bgColor = dxf.fill;
  if (dxf.color) prev.textColor = dxf.color;
  if (dxf.bold) prev.bold = true;
  map.set(key, prev);
}

function evaluateSimpleExpression(expr: string, val: number): boolean | null {
  const m = /^\s*\$?[A-Z]+\$?\d+\s*(>=|<=|<>|>|<|=)\s*(-?\d+(?:\.\d+)?)\s*$/i.exec(expr);
  if (!m) return null;
  const op = m[1];
  const rhs = Number.parseFloat(m[2] ?? "");
  if (!Number.isFinite(rhs)) return null;
  if (op === ">") return val > rhs;
  if (op === ">=") return val >= rhs;
  if (op === "<") return val < rhs;
  if (op === "<=") return val <= rhs;
  if (op === "=") return val === rhs;
  return val !== rhs;
}

function applyCellIsOrExprRule(
  sheet: XlsxSheet,
  rule: NonNullable<XlsxSheet["conditionalRules"]>[number],
  map: Map<string, XlsxConditionalStyle>,
): void {
  const dxf = rule.dxfId !== undefined ? sheet.dxfs?.[rule.dxfId] : undefined;
  if (!dxf) return;
  const formulas = rule.formulas ?? [];
  for (const key of expandSqrefCells(rule.sqref)) {
    const val = getNumericCellValue(sheet.cells.get(key));
    if (val === null) continue;
    const hit =
      rule.type === "cellIs"
        ? evaluateCellIs(rule.operator ?? "", val, formulas)
        : Boolean(evaluateSimpleExpression(formulas[0] ?? "", val));
    if (hit) applyDxfStyle(map, key, dxf);
  }
}

function applyRuleToMap(
  sheet: XlsxSheet,
  rule: NonNullable<XlsxSheet["conditionalRules"]>[number],
  map: Map<string, XlsxConditionalStyle>,
): void {
  if (rule.type === "cellIs" || rule.type === "expression") {
    applyCellIsOrExprRule(sheet, rule, map);
    return;
  }
  if (rule.type === "unsupported") return;
  const nums: Array<{ key: string; val: number }> = [];
  for (const key of expandSqrefCells(rule.sqref)) {
    const val = getNumericCellValue(sheet.cells.get(key));
    if (val !== null) nums.push({ key, val });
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

/** Evaluates XLSX `colorScale`, `dataBar`, `cellIs`, and simple `expression` rules using raw values (#522, #672). */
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

function resolveAnchorBounds(
  anchor: { fromCol: number; fromRow: number; toCol: number; toRow: number },
  layout: XlsxGridLayout,
  minW: number,
  minH: number,
): { x: number; y: number; width: number; height: number } | null {
  if (anchor.toRow < layout.rowStart || anchor.fromRow >= layout.rowEnd) return null;
  const fromC = Math.min(anchor.fromCol, Math.max(0, layout.colXs.length - 1));
  const toC = Math.min(anchor.toCol, Math.max(0, layout.colXs.length - 1));
  const fromR = Math.max(0, anchor.fromRow - layout.rowStart);
  const toR = Math.min(layout.rowYs.length - 1, anchor.toRow - layout.rowStart);
  const x = layout.colXs[fromC] ?? 42;
  const y = layout.rowYs[fromR] ?? 60;
  const endX = (layout.colXs[toC] ?? x + 104) + (layout.colWidths[toC] ?? 0);
  const endY = (layout.rowYs[toR] ?? y + 26) + (layout.rowHeights[toR] ?? 0);
  return { x, y, width: Math.max(minW, endX - x), height: Math.max(minH, endY - y) };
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
    const bounds = resolveAnchorBounds(item, layout, 120, 80);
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

/** Draws embedded worksheet images onto the sheet canvas (#670). */
export async function drawSheetImages(
  ctx: CanvasRenderingContext2D,
  sheet: XlsxSheet,
  layout: XlsxGridLayout,
  media: Map<string, Uint8Array> | undefined,
  cache: Map<string, ImageBitmap | null>,
): Promise<void> {
  if (!sheet.images?.length) return;
  for (const img of sheet.images) {
    const bounds = resolveAnchorBounds(img, layout, 24, 24);
    if (!bounds) continue;
    const { bitmap } = await decodeOfficeImageBitmap(
      img.mediaPath,
      media?.get(img.mediaPath),
      cache,
    );
    if (bitmap) ctx.drawImage(bitmap, bounds.x, bounds.y, bounds.width, bounds.height);
    else
      drawMissingImagePlaceholder(
        ctx,
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        img.mediaPath,
      );
  }
}
