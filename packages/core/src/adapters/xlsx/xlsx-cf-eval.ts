import { evaluateDataBarRatio } from "../office-charts-omml.js";
import {
  evaluateCfNumericFormula,
  getNumericCellValue,
  lookupSheetCell,
  MAX_XLSX_CF_FORMULA_CHARS,
  XLSX_CF_FORMULA_TRUNCATED_WARNING,
} from "./xlsx-cf-formula.js";
import { parseCellRef } from "./xlsx-parser.js";
import type { XlsxCell, XlsxDxfStyle, XlsxSheet } from "./xlsx-types.js";

export interface XlsxConditionalStyle extends Omit<XlsxDxfStyle, "fill" | "color"> {
  bgColor?: string;
  textColor?: string;
  dataBar?: { ratio: number; color: string };
}

interface SqrefRect {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
  anchorRow: number;
  anchorCol: number;
}

const SPARSE_RANGE_AREA_LIMIT = 10_000;
const EXPR_RE =
  /^\s*=?\s*(\$?)([A-Z]+)(\$?)(\d+)\s*(>=|<=|<>|>|<|=)\s*(-?\d+(?:\.\d+)?|"[^"]*")\s*$/i;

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

function parseSqrefRects(sqref: string): SqrefRect[] {
  const rects: SqrefRect[] = [];
  for (const part of sqref.trim().split(/\s+/)) {
    if (!part) continue;
    const [a, b] = part.split(":");
    const start = parseCellRef(a ?? "");
    const end = b ? parseCellRef(b) : start;
    const r0 = Math.min(start.row, end.row);
    const r1 = Math.max(start.row, end.row);
    const c0 = Math.min(start.col, end.col);
    const c1 = Math.max(start.col, end.col);
    rects.push({ r0, r1, c0, c1, anchorRow: r0, anchorCol: c0 });
  }
  return rects;
}

function unquoteLiteral(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function compareOp(op: string, a: number, b: number): boolean {
  if (op === ">") return a > b;
  if (op === ">=") return a >= b;
  if (op === "<") return a < b;
  if (op === "<=") return a <= b;
  if (op === "=") return a === b;
  return a !== b;
}

function warnOnce(sheet: XlsxSheet, msg: string): void {
  if (!sheet.warnings) sheet.warnings = [];
  if (!sheet.warnings.includes(msg)) sheet.warnings.push(msg);
}

const CELL_IS_OPS = new Map<string, string>([
  ["greaterThan", ">"],
  ["greaterThanOrEqual", ">="],
  ["lessThan", "<"],
  ["lessThanOrEqual", "<="],
  ["equal", "="],
  ["notEqual", "<>"],
]);

function evaluateCellIsNumeric(
  operator: string,
  numVal: number,
  formulas: string[],
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
): boolean {
  const raw0 = (formulas[0] ?? "").trim();
  const f0 = evaluateCfNumericFormula(raw0, sheet, targetRow, targetCol, anchorRow, anchorCol);
  if (f0 === null) {
    const formulaLen = raw0.startsWith("=") ? raw0.length - 1 : raw0.length;
    if (raw0 && formulaLen <= MAX_XLSX_CF_FORMULA_CHARS) {
      warnOnce(sheet, `Unsupported cellIs conditional formula: "${raw0}"`);
    }
    return false;
  }
  if (operator === "between" || operator === "notBetween") {
    const f1 = evaluateCfNumericFormula(
      formulas[1] ?? "",
      sheet,
      targetRow,
      targetCol,
      anchorRow,
      anchorCol,
    );
    if (f1 === null) return false;
    const inRange = numVal >= Math.min(f0, f1) && numVal <= Math.max(f0, f1);
    return operator === "between" ? inRange : !inRange;
  }
  const op = CELL_IS_OPS.get(operator);
  return op ? compareOp(op, numVal, f0) : false;
}

function evaluateCellIs(
  operator: string,
  cell: XlsxCell | undefined,
  formulas: string[],
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
): boolean {
  if (!cell) return false;
  const raw0 = (formulas[0] ?? "").trim();
  const numVal = getNumericCellValue(cell);
  if (numVal !== null && !raw0.startsWith('"')) {
    return evaluateCellIsNumeric(
      operator,
      numVal,
      formulas,
      sheet,
      targetRow,
      targetCol,
      anchorRow,
      anchorCol,
    );
  }
  if (operator === "equal" || operator === "notEqual") {
    const eq = cell.value.trim().toLowerCase() === unquoteLiteral(raw0).toLowerCase();
    return operator === "equal" ? eq : !eq;
  }
  return false;
}

interface ParsedRefExpr {
  absCol: boolean;
  refCol: number;
  absRow: boolean;
  refRow: number;
  op: string;
  rhsRaw: string;
}

function parseRefExpression(expr: string, sheet?: XlsxSheet): ParsedRefExpr | null {
  if (expr.length > MAX_XLSX_CF_FORMULA_CHARS) {
    if (sheet) warnOnce(sheet, XLSX_CF_FORMULA_TRUNCATED_WARNING);
    return null;
  }
  const m = EXPR_RE.exec(expr);
  if (!m?.[2] || !m[4] || !m[5] || m[6] === undefined) return null;
  const { row, col } = parseCellRef(`${m[2]}${m[4]}`);
  return {
    absCol: m[1] === "$",
    refCol: col,
    absRow: m[3] === "$",
    refRow: row,
    op: m[5],
    rhsRaw: m[6],
  };
}

function evaluateRefExpression(
  parsed: ParsedRefExpr,
  sheet: XlsxSheet,
  targetRow: number,
  targetCol: number,
  anchorRow: number,
  anchorCol: number,
): boolean {
  const lookupRow = parsed.absRow ? parsed.refRow : parsed.refRow + (targetRow - anchorRow);
  const lookupCol = parsed.absCol ? parsed.refCol : parsed.refCol + (targetCol - anchorCol);
  const refCell = lookupSheetCell(sheet, `${lookupRow}:${lookupCol}`);
  if (parsed.rhsRaw.startsWith('"')) {
    const rhsStr = unquoteLiteral(parsed.rhsRaw).toLowerCase();
    const cellStr = (refCell?.value ?? "").trim().toLowerCase();
    if (parsed.op === "=") return cellStr === rhsStr;
    if (parsed.op === "<>") return cellStr !== rhsStr;
    return false;
  }
  const numVal = getNumericCellValue(refCell);
  const rhsNum = Number.parseFloat(parsed.rhsRaw);
  if (numVal === null || !Number.isFinite(rhsNum)) return false;
  return compareOp(parsed.op, numVal, rhsNum);
}

function applyDxfFirstWins(
  map: Map<string, XlsxConditionalStyle>,
  key: string,
  dxf: XlsxDxfStyle,
): void {
  const { fill, color, borders, ...attributes } = dxf;
  const prev: XlsxConditionalStyle = { ...attributes, ...map.get(key) };
  if (!prev.bgColor && fill) prev.bgColor = fill;
  if (!prev.textColor && color) prev.textColor = color;
  if (borders) prev.borders = { ...borders, ...prev.borders };
  map.set(key, prev);
}

function pushRectCoords(r0: number, r1: number, c0: number, c1: number) {
  const out: Array<{ row: number; col: number }> = [];
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) out.push({ row: r, col: c });
  }
  return out;
}

function collectTargetCoords(
  sheet: XlsxSheet,
  rect: SqrefRect,
  includeEmpty: boolean,
): Array<{ row: number; col: number }> {
  const area = (rect.r1 - rect.r0 + 1) * (rect.c1 - rect.c0 + 1);
  if (includeEmpty) {
    if (area <= SPARSE_RANGE_AREA_LIMIT) return pushRectCoords(rect.r0, rect.r1, rect.c0, rect.c1);
    // Clip giant ranges to the sheet's visible bounds so empty cells inside visible area still evaluate (#895).
    const r1 = Math.min(rect.r1, Math.max(0, sheet.rows - 1));
    const c1 = Math.min(rect.c1, Math.max(0, sheet.cols - 1));
    const clippedArea = Math.max(0, r1 - rect.r0 + 1) * Math.max(0, c1 - rect.c0 + 1);
    if (clippedArea > 0 && clippedArea <= SPARSE_RANGE_AREA_LIMIT) {
      return pushRectCoords(rect.r0, r1, rect.c0, c1);
    }
  }
  const out: Array<{ row: number; col: number }> = [];
  for (const cell of sheet.cells.values()) {
    if (cell.row >= rect.r0 && cell.row <= rect.r1 && cell.col >= rect.c0 && cell.col <= rect.c1) {
      out.push({ row: cell.row, col: cell.col });
    }
  }
  return out;
}

function evaluateRuleRect(
  sheet: XlsxSheet,
  rule: NonNullable<XlsxSheet["conditionalRules"]>[number],
  rect: SqrefRect,
  parsedExpr: ParsedRefExpr | null,
  dxf: XlsxDxfStyle,
  map: Map<string, XlsxConditionalStyle>,
  stopped: Set<string>,
): void {
  const formulas = rule.formulas ?? [];
  for (const { row, col } of collectTargetCoords(sheet, rect, rule.type === "expression")) {
    const key = `${row}:${col}`;
    if (stopped.has(key)) continue;
    const hit = parsedExpr
      ? evaluateRefExpression(parsedExpr, sheet, row, col, rect.anchorRow, rect.anchorCol)
      : evaluateCellIs(
          rule.operator ?? "",
          sheet.cells.get(key),
          formulas,
          sheet,
          row,
          col,
          rect.anchorRow,
          rect.anchorCol,
        );
    if (!hit) continue;
    applyDxfFirstWins(map, key, dxf);
    if (rule.stopIfTrue) stopped.add(key);
  }
}

function applyCellIsOrExprRule(
  sheet: XlsxSheet,
  rule: NonNullable<XlsxSheet["conditionalRules"]>[number],
  map: Map<string, XlsxConditionalStyle>,
  stopped: Set<string>,
): void {
  const dxf = rule.dxfId !== undefined ? sheet.dxfs?.[rule.dxfId] : undefined;
  if (!dxf) return;
  const parsedExpr =
    rule.type === "expression" ? parseRefExpression(rule.formulas?.[0] ?? "", sheet) : null;
  if (rule.type === "expression" && !parsedExpr) return;
  for (const rect of parseSqrefRects(rule.sqref)) {
    evaluateRuleRect(sheet, rule, rect, parsedExpr, dxf, map, stopped);
  }
}

function collectNumericRuleTargets(
  sheet: XlsxSheet,
  sqref: string,
  stopped: Set<string>,
): Array<{ key: string; val: number }> {
  const nums: Array<{ key: string; val: number }> = [];
  for (const rect of parseSqrefRects(sqref)) {
    for (const { row, col } of collectTargetCoords(sheet, rect, false)) {
      const key = `${row}:${col}`;
      if (stopped.has(key)) continue;
      const val = getNumericCellValue(sheet.cells.get(key));
      if (val !== null) nums.push({ key, val });
    }
  }
  return nums;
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

function applyScaleOrBarRule(
  sheet: XlsxSheet,
  rule: NonNullable<XlsxSheet["conditionalRules"]>[number],
  map: Map<string, XlsxConditionalStyle>,
  stopped: Set<string>,
): void {
  const nums = collectNumericRuleTargets(sheet, rule.sqref, stopped);
  if (nums.length === 0) return;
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

/**
 * Evaluates XLSX conditional formatting rules in ascending `priority` order with
 * per-cell `stopIfTrue`, sparse large-range clipping, hidden-col refs, numeric
 * formulas, fixed `cfvo` bounds, and loop-based min/max (#882, #893–#896).
 */
export function buildConditionalFillMap(sheet: XlsxSheet): Map<string, XlsxConditionalStyle> {
  const map = new Map<string, XlsxConditionalStyle>();
  const rules = [...(sheet.conditionalRules ?? [])].sort(
    (a, b) => (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER),
  );
  const stopped = new Set<string>();
  for (const rule of rules) {
    if (rule.type === "cellIs" || rule.type === "expression") {
      applyCellIsOrExprRule(sheet, rule, map, stopped);
    } else if (rule.type !== "unsupported") {
      applyScaleOrBarRule(sheet, rule, map, stopped);
    }
  }
  return map;
}
