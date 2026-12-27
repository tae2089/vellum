import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { XlsxConditionalRule } from "../office-charts-omml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { isReadableCfFormula, MAX_XLSX_CF_FORMULA_CHARS } from "./xlsx-cf-formula.js";
import { DEFAULT_THEME_SLOTS, resolveColorTag } from "./xlsx-colors.js";
import { isTruthyXmlAttr } from "./xlsx-cols.js";
import type { XlsxSheet } from "./xlsx-types.js";

/** One `<cfvo>`: an end or middle point of a colour scale or data bar. */
export interface XlsxCfThreshold {
  type: string;
  value: string;
}

export interface XlsxDataBarOptions {
  /** Bar lengths in percent of the cell width. */
  minLength: number;
  maxLength: number;
  hideValue: boolean;
  color?: string;
  /** Present only for Excel 2010 bars; older ones have no axis, border or fill choice. */
  extended?: XlsxExtendedBarOptions;
}

export interface XlsxExtendedBarOptions {
  gradient: boolean;
  direction: "context" | "leftToRight" | "rightToLeft";
  axisPosition: "automatic" | "middle" | "none";
  axisColor: string;
  negativeColor?: string;
  borderColor?: string;
  negativeBorderColor?: string;
}

export interface XlsxScaleDetails {
  thresholds: XlsxCfThreshold[];
  colors: string[];
  bar?: XlsxDataBarOptions;
}

/** A conditional rule with the parts that need the theme or the `x14` extension to be read. */
export interface XlsxDetailedRule extends XlsxConditionalRule {
  details?: XlsxScaleDetails;
}

type TagBlock = ReturnType<typeof matchTagBlocks>[number];

interface ExtendedRule {
  id: string;
  sqref: string;
  priority?: number;
  bar: TagBlock;
}

/** Text and logical thresholds are compared as text, so they need no numeric evaluation. */
const TEXT_THRESHOLD_RE = /^=?\s*(?:"|(?:TRUE|FALSE)\s*$)/i;
const LINK_ID_RE = /<(?:\w+:)?id\s*>([^<]+)</;
const VALUE_THRESHOLDS = new Set(["num", "percent", "percentile", "formula"]);

function parseThresholds(body: string): XlsxCfThreshold[] {
  return matchTagBlocks(body, "cfvo").map((cfvo) => {
    const formula = matchTagBlocks(cfvo.body, "f")[0]?.body;
    return {
      type: getXmlAttr(cfvo.header, "type") ?? "",
      value: (formula ? decodeXmlEntities(formula) : (getXmlAttr(cfvo.header, "val") ?? "")).trim(),
    };
  });
}

function parseLength(header: string, name: string, fallback: number): number {
  const value = Number.parseFloat(getXmlAttr(header, name) ?? "");
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : fallback;
}

function isHidden(header: string): boolean {
  const showValue = getXmlAttr(header, "showValue");
  return showValue !== null && !isTruthyXmlAttr(showValue);
}

function flag(header: string, name: string, fallback: boolean): boolean {
  const value = getXmlAttr(header, name);
  return value === null ? fallback : isTruthyXmlAttr(value);
}

function parseExtendedBar(
  bar: TagBlock,
  positiveColor: string | undefined,
  color: (tag: string) => string | undefined,
): XlsxExtendedBarOptions {
  const direction = getXmlAttr(bar.header, "direction");
  const axis = getXmlAttr(bar.header, "axisPosition");
  const border = flag(bar.header, "border", false);
  const borderColor = border ? (color("borderColor") ?? positiveColor) : undefined;
  const sameFill = flag(bar.header, "negativeBarColorSameAsPositive", false);
  const sameBorder = flag(bar.header, "negativeBarBorderColorSameAsPositive", true);
  return {
    gradient: flag(bar.header, "gradient", true),
    direction: direction === "leftToRight" || direction === "rightToLeft" ? direction : "context",
    axisPosition: axis === "middle" || axis === "none" ? axis : "automatic",
    axisColor: color("axisColor") ?? "#000000",
    negativeColor: sameFill ? undefined : color("negativeFillColor"),
    borderColor,
    negativeBorderColor: border && !sameBorder ? color("negativeBorderColor") : borderColor,
  };
}

function parseBarDetails(
  base: TagBlock | undefined,
  extended: TagBlock | undefined,
  themeSlots: string[],
): XlsxScaleDetails | undefined {
  const source = extended ?? base;
  if (!source) return undefined;
  const colorOf = (block: TagBlock | undefined, tag: string) =>
    resolveColorTag(matchTagBlocks(block?.body ?? "", tag)[0]?.header, themeSlots)?.toLowerCase();
  const color = colorOf(extended, "fillColor") ?? colorOf(base, "color");
  return {
    thresholds: parseThresholds(source.body),
    colors: color ? [color] : [],
    bar: {
      minLength: parseLength(source.header, "minLength", 10),
      maxLength: parseLength(source.header, "maxLength", 90),
      hideValue: isHidden(source.header) || isHidden(base?.header ?? ""),
      ...(extended
        ? { extended: parseExtendedBar(extended, color, (tag) => colorOf(extended, tag)) }
        : {}),
    },
  };
}

function parseScaleDetails(body: string, themeSlots: string[]): XlsxScaleDetails | undefined {
  const scale = matchTagBlocks(body, "colorScale")[0];
  if (!scale) return undefined;
  const colors = matchTagBlocks(scale.body, "color").map(
    (tag) => resolveColorTag(tag.header, themeSlots)?.toLowerCase() ?? "#ffffff",
  );
  return { thresholds: parseThresholds(scale.body), colors };
}

/** Data bar rules of the `x14:conditionalFormattings` extension. */
function parseExtendedRules(sheetXml: string): ExtendedRule[] {
  const rules: ExtendedRule[] = [];
  for (const list of matchTagBlocks(sheetXml, "conditionalFormattings")) {
    for (const block of matchTagBlocks(list.body, "conditionalFormatting")) {
      const sqref = decodeXmlEntities(matchTagBlocks(block.body, "sqref")[0]?.body ?? "").trim();
      for (const rule of matchTagBlocks(block.body, "cfRule")) {
        const bar = matchTagBlocks(rule.body, "dataBar")[0];
        if (!bar) continue;
        const priority = Number.parseInt(getXmlAttr(rule.header, "priority") ?? "", 10);
        rules.push({
          id: (getXmlAttr(rule.header, "id") ?? "").toUpperCase(),
          sqref,
          ...(Number.isFinite(priority) ? { priority } : {}),
          bar,
        });
      }
    }
  }
  return rules;
}

function attachDetails(sheetXml: string, sheet: XlsxSheet, themeSlots: string[]): void {
  const rules: XlsxDetailedRule[] = [...(sheet.conditionalRules ?? [])];
  // Same walk as `parseConditionalFormatting`, so the n-th body belongs to the n-th rule.
  const bodies = matchBalancedTags(sheetXml, ["conditionalFormatting"]).flatMap((block) =>
    matchBalancedTags(block.body, ["cfRule"]).map((rule) => rule.body),
  );
  const extended = parseExtendedRules(sheetXml);
  const byId = new Map(extended.map((rule) => [rule.id, rule]));
  const linked = new Set<ExtendedRule>();
  rules.forEach((rule, i) => {
    const body = bodies[i] ?? "";
    if (rule.type === "colorScale") rule.details = parseScaleDetails(body, themeSlots);
    if (rule.type !== "dataBar") return;
    const id = LINK_ID_RE.exec(body)?.[1]?.trim().toUpperCase();
    const match = id ? byId.get(id) : undefined;
    if (match) linked.add(match);
    rule.details = parseBarDetails(matchTagBlocks(body, "dataBar")[0], match?.bar, themeSlots);
  });
  for (const { sqref, priority, bar, ...rest } of extended.filter((rule) => !linked.has(rule))) {
    // A linked rule may repeat an id; only rules without a base counterpart stand alone.
    if (!sqref || linked.has(byId.get(rest.id) as ExtendedRule)) continue;
    rules.push({
      sqref,
      type: "dataBar",
      colors: [],
      ...(priority === undefined ? {} : { priority }),
      details: parseBarDetails(undefined, bar, themeSlots),
    });
  }
  if (rules.length > 0) sheet.conditionalRules = rules;
}

function thresholdFormulas(rule: XlsxDetailedRule): string[] {
  if (rule.type === "cellIs") return rule.formulas ?? [];
  const values = rule.details?.thresholds.filter((t) => VALUE_THRESHOLDS.has(t.type)) ?? [];
  return values.map((t) => t.value).filter((v) => v !== "" && !Number.isFinite(Number(v)));
}

function isReadableThreshold(formula: string): boolean {
  // Overlong formulas have their own warning.
  if (formula.length > MAX_XLSX_CF_FORMULA_CHARS) return true;
  return TEXT_THRESHOLD_RE.test(formula) || isReadableCfFormula(formula);
}

/**
 * Adds theme colours, thresholds and data bar settings to the sheet's conditional rules, and
 * reports thresholds the viewer cannot evaluate as document warnings.
 */
export function applyConditionalRuleDetails(
  sheetXml: string,
  sheet: XlsxSheet,
  themeSlots: readonly string[],
  warnings: string[],
): void {
  attachDetails(sheetXml, sheet, [...(themeSlots.length > 0 ? themeSlots : DEFAULT_THEME_SLOTS)]);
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
