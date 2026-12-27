import { decodeXmlEntities } from "../xml-entities.js";
import {
  OOXML_CHART_MAX_POINT_INDEX,
  OOXML_CHART_MAX_POINTS,
  OOXML_CHART_MAX_SERIES,
  OOXML_CHART_MAX_TOTAL_POINTS,
  type OoxmlChart,
  type OoxmlChartAxis,
  type OoxmlChartSeries,
  type OoxmlChartType,
  parseOoxmlChartXml,
} from "./office-chart-parser.js";
import { renderOoxmlChartToCanvas } from "./office-chart-render.js";
import { formatOmmlToPlainText, type OmmlNode, parseOmmlMath } from "./office-omml.js";
import { extractAllTagBodies, matchBalancedTags } from "./office-xml-balance.js";

export type { OmmlNode, OoxmlChart, OoxmlChartAxis, OoxmlChartSeries, OoxmlChartType };
export {
  formatOmmlToPlainText,
  OOXML_CHART_MAX_POINT_INDEX,
  OOXML_CHART_MAX_POINTS,
  OOXML_CHART_MAX_SERIES,
  OOXML_CHART_MAX_TOTAL_POINTS,
  parseOmmlMath,
  parseOoxmlChartXml,
  renderOoxmlChartToCanvas,
};

export interface XlsxConditionalRule {
  sqref: string;
  type: "colorScale" | "dataBar" | "cellIs" | "expression" | "unsupported";
  colors: string[];
  minValue?: number;
  maxValue?: number;
  operator?: string;
  formulas?: string[];
  dxfId?: number;
  rawType?: string;
  priority?: number;
  stopIfTrue?: boolean;
}

export type PptxPresetShapeType = "rect" | "roundRect" | "ellipse" | "triangle" | "rightArrow";

function parseCfRuleMeta(
  ruleTag: string,
): Pick<XlsxConditionalRule, "priority" | "stopIfTrue" | "dxfId"> {
  const dxfRaw = /\bdxfId\s*=\s*["'](\d+)["']/.exec(ruleTag)?.[1];
  const dxfId = dxfRaw !== undefined ? Number.parseInt(dxfRaw, 10) : undefined;
  const prioRaw = /\bpriority\s*=\s*["'](\d+)["']/.exec(ruleTag)?.[1];
  const priority = prioRaw !== undefined ? Number.parseInt(prioRaw, 10) : undefined;
  const stopRaw = /\bstopIfTrue\s*=\s*["']([^"']+)["']/.exec(ruleTag)?.[1]?.toLowerCase();
  const stopIfTrue = stopRaw === "1" || stopRaw === "true";
  return {
    ...(priority !== undefined && Number.isFinite(priority) ? { priority } : {}),
    ...(stopIfTrue ? { stopIfTrue: true } : {}),
    ...(dxfId !== undefined && Number.isFinite(dxfId) ? { dxfId } : {}),
  };
}

function parseCfvoNumericBounds(ruleBody: string): { minValue?: number; maxValue?: number } {
  const cfvos = [...ruleBody.matchAll(/<cfvo\b([^>]*?)\/?>/gi)];
  if (cfvos.length < 2) return {};
  const bound = (attrs: string): number | undefined => {
    if (/\btype\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase() !== "num")
      return undefined;
    const n = Number.parseFloat(/\bval\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1] ?? "");
    return Number.isFinite(n) ? n : undefined;
  };
  const minValue = bound(cfvos[0]?.[1] ?? "");
  const maxValue = bound(cfvos.at(-1)?.[1] ?? "");
  return {
    ...(minValue !== undefined ? { minValue } : {}),
    ...(maxValue !== undefined ? { maxValue } : {}),
  };
}

function parseSingleCfRule(sqref: string, ruleTag: string, ruleBody: string): XlsxConditionalRule {
  const rawType = /\btype\s*=\s*["']([^"']+)["']/.exec(ruleTag)?.[1] ?? "";
  const operator = /\boperator\s*=\s*["']([^"']+)["']/.exec(ruleTag)?.[1];
  const meta = parseCfRuleMeta(ruleTag);
  const colors = [...ruleBody.matchAll(/rgb\s*=\s*["']([0-9A-Fa-f]{6,8})["']/g)].map(
    (m) => `#${(m[1] ?? "").slice(-6)}`,
  );
  const formulas = extractAllTagBodies(ruleBody, "formula").map((f) => decodeXmlEntities(f.trim()));
  if (rawType === "colorScale" || /<colorScale[\s>]/.test(ruleBody)) {
    return { sqref, type: "colorScale", colors, ...meta, ...parseCfvoNumericBounds(ruleBody) };
  }
  if (rawType === "dataBar" || /<dataBar[\s>]/.test(ruleBody)) {
    return { sqref, type: "dataBar", colors, ...meta, ...parseCfvoNumericBounds(ruleBody) };
  }
  if (rawType === "cellIs" || rawType === "expression") {
    return {
      sqref,
      type: rawType,
      colors,
      ...meta,
      ...(operator ? { operator } : {}),
      ...(formulas.length > 0 ? { formulas } : {}),
      rawType,
    };
  }
  return { sqref, type: "unsupported", colors, ...meta, rawType: rawType || "unknown" };
}

/** Parses XLSX `<conditionalFormatting>` rules (`colorScale`, `dataBar`, `cellIs`, `expression`). (#522, #672) */
export function parseConditionalFormatting(sheetXml: string): XlsxConditionalRule[] {
  const rules: XlsxConditionalRule[] = [];
  for (const block of matchBalancedTags(sheetXml, ["conditionalFormatting"])) {
    const sqref = /sqref\s*=\s*["']([^"']+)["']/.exec(block.attrs)?.[1] ?? "";
    for (const cf of matchBalancedTags(block.body, ["cfRule"])) {
      rules.push(parseSingleCfRule(sqref, cf.attrs, cf.body));
    }
  }
  return rules;
}

/** Returns clamped `[0, 1]` width ratio for an XLSX `dataBar` cell value. */
export function evaluateDataBarRatio(value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || max <= min) return 0;
  return Math.max(0, Math.min(1, (value - min) / (max - min)));
}

/** Traces and fills/strokes common PPTX `a:prstGeom` preset shapes onto a 2D Canvas. */
export function drawPptxPresetShape(
  ctx: CanvasRenderingContext2D,
  shape: PptxPresetShapeType,
  rect: { x: number; y: number; width: number; height: number },
  style: { fill?: string; stroke?: string; lineWidth?: number } = {},
): void {
  const { x, y, width: w, height: h } = rect;
  ctx.save();
  ctx.beginPath();
  if (shape === "ellipse") {
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (shape === "triangle") {
    ctx.moveTo(x + w / 2, y);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
  } else if (shape === "rightArrow") {
    const headX = x + w * 0.65;
    const shaftTop = y + h * 0.25;
    const shaftBot = y + h * 0.75;
    ctx.moveTo(x, shaftTop);
    ctx.lineTo(headX, shaftTop);
    ctx.lineTo(headX, y);
    ctx.lineTo(x + w, y + h / 2);
    ctx.lineTo(headX, y + h);
    ctx.lineTo(headX, shaftBot);
    ctx.lineTo(x, shaftBot);
    ctx.closePath();
  } else if (shape === "roundRect") {
    const r = Math.min(12, w * 0.15, h * 0.15);
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
  if (style.fill) {
    ctx.fillStyle = style.fill;
    ctx.fill();
  }
  if (style.stroke) {
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = style.lineWidth ?? 1;
    ctx.stroke();
  }
  ctx.restore();
}
