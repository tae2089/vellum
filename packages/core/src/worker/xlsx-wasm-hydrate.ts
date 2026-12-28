import {
  isReadableCfFormula,
  MAX_XLSX_CF_FORMULA_CHARS,
} from "../adapters/xlsx/xlsx-cf-formula.js";
import type { XlsxDetailedRule } from "../adapters/xlsx/xlsx-cf-rules.js";
import type {
  XlsxBandStyle,
  XlsxCell,
  XlsxHiddenSummary,
  XlsxParsedWorkbook,
  XlsxSheet,
  XlsxTableStyle,
  XlsxTableStyleCatalog,
} from "../adapters/xlsx/xlsx-types.js";
import { VellumError, type VellumErrorCode } from "../errors.js";
import {
  type OoxmlWasmExports,
  parseXlsxWorkbookWithWasm,
  type WasmXlsxWorkbookOptions,
} from "./office-wasm-bridge.js";

const WASM_UNAVAILABLE_MESSAGE =
  "Failed to load Vellum WASM engine. Verify that vellum_core.wasm and vellum_core.mjs are served under assetsPath (default: /vellum-assets).";

function toStringMap<V>(raw: unknown): Map<string, V> {
  if (raw instanceof Map) return raw as Map<string, V>;
  const map = new Map<string, V>();
  if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw as Record<string, V>)) {
      map.set(key, value);
    }
  }
  return map;
}

function toNumberMap<V>(raw: unknown): Map<number, V> {
  if (raw instanceof Map) return raw as Map<number, V>;
  const map = new Map<number, V>();
  if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw as Record<string, V>)) {
      const idx = Number(key);
      if (Number.isFinite(idx)) map.set(idx, value);
    }
  }
  return map;
}

function toNumberSet(raw: unknown): Set<number> | undefined {
  if (raw instanceof Set) return raw.size > 0 ? (raw as Set<number>) : undefined;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return new Set(raw as number[]);
}

function hydrateTableStyles(raw: unknown): XlsxTableStyleCatalog | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    ...(obj as Omit<XlsxTableStyleCatalog, "custom">),
    custom: toStringMap<XlsxTableStyle>(obj.custom),
  };
}

function hydrateInCellImages(raw: unknown): Map<number, Map<number, string>> | undefined {
  if (raw instanceof Map) return raw as Map<number, Map<number, string>>;
  if (!raw || typeof raw !== "object") return undefined;
  const outer = new Map<number, Map<number, string>>();
  for (const [rowKey, cols] of Object.entries(raw as Record<string, unknown>)) {
    const r = Number(rowKey);
    if (!Number.isFinite(r)) continue;
    const inner = toNumberMap<string>(cols);
    if (inner.size > 0) outer.set(r, inner);
  }
  return outer.size > 0 ? outer : undefined;
}

function hydrateShapeTextBoxes(shapes: unknown): void {
  if (!Array.isArray(shapes)) return;
  for (const item of shapes) {
    if (!item || typeof item !== "object") continue;
    const tb = (item as { textBox?: Record<string, unknown> }).textBox;
    if (tb && typeof tb === "object" && !tb.insets) {
      tb.insets = { left: 9.6, right: 9.6, top: 4.8, bottom: 4.8 };
    }
  }
}

function deduplicateSparklineStyles(sparklines: unknown): void {
  if (!Array.isArray(sparklines) || sparklines.length < 2) return;
  const seen = new Map<string, unknown>();
  for (const item of sparklines) {
    if (!item || typeof item !== "object") continue;
    const sp = item as { style?: unknown };
    if (!sp.style || typeof sp.style !== "object") continue;
    const key = JSON.stringify(sp.style);
    const existing = seen.get(key);
    if (existing) sp.style = existing;
    else seen.set(key, sp.style);
  }
}

function hydrateSheet(raw: Record<string, unknown>): XlsxSheet {
  const sheet: Record<string, unknown> = {
    ...raw,
    cells: toStringMap<XlsxCell>(raw.cells),
    colWidths: toNumberMap<number>(raw.colWidths),
  };
  if (raw.hiddenCells !== undefined) {
    sheet.hiddenCells = toStringMap<XlsxCell>(raw.hiddenCells);
  }
  if (raw.rowHeights !== undefined) {
    sheet.rowHeights = toNumberMap<number>(raw.rowHeights);
  }
  const hiddenRows = toNumberSet(raw.hiddenRows);
  if (hiddenRows) sheet.hiddenRows = hiddenRows;
  else delete sheet.hiddenRows;
  const hiddenCols = toNumberSet(raw.hiddenCols);
  if (hiddenCols) sheet.hiddenCols = hiddenCols;
  else delete sheet.hiddenCols;
  if (raw.rowStyles !== undefined) {
    sheet.rowStyles = toNumberMap<XlsxBandStyle>(raw.rowStyles);
  }
  if (raw.colStyles !== undefined) {
    sheet.colStyles = toNumberMap<XlsxBandStyle>(raw.colStyles);
  }
  if (raw.tableStyles !== undefined) {
    sheet.tableStyles = hydrateTableStyles(raw.tableStyles);
  }
  if (raw.inCellImages !== undefined) {
    sheet.inCellImages = hydrateInCellImages(raw.inCellImages);
  }
  const ps = sheet.printSettings as { headerFooter?: { pictures?: unknown } } | undefined;
  if (ps?.headerFooter?.pictures && !(ps.headerFooter.pictures instanceof Map)) {
    ps.headerFooter.pictures = toStringMap(ps.headerFooter.pictures);
  }
  hydrateShapeTextBoxes(sheet.shapes);
  deduplicateSparklineStyles(sheet.sparklines);
  return sheet as unknown as XlsxSheet;
}

const TEXT_THRESHOLD_RE = /^=?\s*(?:"|(?:TRUE|FALSE)\s*$)/i;
const VALUE_THRESHOLDS = new Set(["num", "percent", "percentile", "formula"]);

function appendUnsupportedCfFormulaWarnings(sheet: XlsxSheet, warnings: string[]): void {
  const rules = sheet.conditionalRules as XlsxDetailedRule[] | undefined;
  if (!rules?.length) return;
  const unreadable = new Set<string>();
  for (const rule of rules) {
    const formulas =
      rule.type === "cellIs"
        ? (rule.formulas ?? [])
        : (rule.details?.thresholds ?? [])
            .filter((t) => VALUE_THRESHOLDS.has(t.type))
            .map((t) => t.value)
            .filter((v) => v !== "" && !Number.isFinite(Number(v)));
    for (const raw of formulas) {
      const formula = raw.trim();
      if (formula.length > MAX_XLSX_CF_FORMULA_CHARS) continue;
      if (!TEXT_THRESHOLD_RE.test(formula) && !isReadableCfFormula(formula)) {
        unreadable.add(formula);
      }
    }
  }
  for (const formula of unreadable) {
    const msg = `Sheet "${sheet.name}": unsupported conditional formatting formula "${formula}".`;
    if (!warnings.includes(msg)) warnings.push(msg);
  }
}

/**
 * Hydrates a plain/VXW1-decoded Rust XLSX workbook payload into the runtime
 * `XlsxParsedWorkbook` shape (`Map`/`Set` fields expected by the renderer).
 */
export function hydrateXlsxWorkbook(raw: Record<string, unknown>): XlsxParsedWorkbook {
  const rawSheets = Array.isArray(raw.sheets) ? (raw.sheets as Record<string, unknown>[]) : [];
  const sheets = rawSheets.map(hydrateSheet);
  const warnings = Array.isArray(raw.warnings) ? [...(raw.warnings as string[])] : [];
  for (const sh of sheets) appendUnsupportedCfFormulaWarnings(sh, warnings);
  const workbook: XlsxParsedWorkbook = {
    title: typeof raw.title === "string" ? raw.title : "",
    sheets,
    hiddenSummary: raw.hiddenSummary as XlsxHiddenSummary,
  };
  if (Array.isArray(raw.sharedStrings)) {
    workbook.sharedStrings = raw.sharedStrings as string[];
  }
  if (raw.media instanceof Map) {
    workbook.media = raw.media as Map<string, Uint8Array>;
  }
  if (warnings.length > 0) {
    workbook.warnings = warnings;
  }
  return workbook;
}

/**
 * Parses an XLSX archive exclusively via `vellum_core.wasm` (VXW1 binary protocol).
 * Throws `VellumError("WASM_LOAD_FAILED")` if WASM is unavailable.
 */
export function parseXlsxWorkbookFromWasm(
  bytes: Uint8Array,
  fileName: string,
  options?: WasmXlsxWorkbookOptions,
  mod?: OoxmlWasmExports | null,
): XlsxParsedWorkbook {
  const envelope = parseXlsxWorkbookWithWasm(bytes, fileName, options, mod, true);
  if (!envelope) {
    throw new VellumError("WASM_LOAD_FAILED", WASM_UNAVAILABLE_MESSAGE);
  }
  if (!envelope.ok) {
    throw new VellumError(envelope.code as VellumErrorCode, envelope.message);
  }
  return hydrateXlsxWorkbook(envelope.workbook);
}
