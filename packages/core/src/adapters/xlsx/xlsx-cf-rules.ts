import type { XlsxConditionalRule } from "../office-charts-omml.js";
import { isReadableCfFormula, MAX_XLSX_CF_FORMULA_CHARS } from "./xlsx-cf-formula.js";
import type { XlsxSheet } from "./xlsx-types.js";

/** Text and logical thresholds are compared as text, so they need no numeric evaluation. */
const TEXT_THRESHOLD_RE = /^=?\s*(?:"|(?:TRUE|FALSE)\s*$)/i;

function thresholdFormulas(rule: XlsxConditionalRule): string[] {
  return rule.type === "cellIs" ? (rule.formulas ?? []) : [];
}

function isReadableThreshold(formula: string): boolean {
  // Overlong formulas have their own warning.
  if (formula.length > MAX_XLSX_CF_FORMULA_CHARS) return true;
  return TEXT_THRESHOLD_RE.test(formula) || isReadableCfFormula(formula);
}

/** Reports conditional formatting thresholds the viewer cannot evaluate as document warnings. */
export function applyConditionalRuleDetails(sheet: XlsxSheet, warnings: string[]): void {
  const unreadable = new Set<string>();
  for (const rule of sheet.conditionalRules ?? []) {
    for (const formula of thresholdFormulas(rule)) {
      if (!isReadableThreshold(formula.trim())) unreadable.add(formula.trim());
    }
  }
  for (const formula of unreadable) {
    warnings.push(
      `Sheet "${sheet.name}": unsupported conditional formatting formula "${formula}".`,
    );
  }
}
