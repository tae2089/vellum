import { decodeXmlEntities } from "./docx/docx-xml.js";
import { renderOoxmlChartToCanvas } from "./office-chart-render.js";
import { formatOmmlToPlainText, type OmmlNode, parseOmmlMath } from "./office-omml.js";
import { matchBalancedTags } from "./office-xml-balance.js";

export type { OmmlNode };
export { formatOmmlToPlainText, parseOmmlMath, renderOoxmlChartToCanvas };

export type OoxmlChartType = "bar" | "line" | "pie" | "unsupported";

export interface OoxmlChartSeries {
  name: string;
  categories: string[];
  values: number[];
  /** Per-series plot type for combo charts (`c:barChart` + `c:lineChart`) (#1027). */
  seriesType?: OoxmlChartType;
  /** X values for scatter charts when present. */
  xValues?: number[];
}

export interface OoxmlChart {
  type: OoxmlChartType;
  title?: string;
  /** Horizontal/vertical bar direction (`bar` or `col`) and grouping (`clustered`, `stacked`, etc.). */
  barDir?: string;
  grouping?: string;
  /** Direct plot type name when `type === "unsupported"` (e.g. `doughnutChart`, `areaChart`, `scatterChart`). */
  unsupportedType?: string;
  series: OoxmlChartSeries[];
}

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

function extractAllTagBodies(xml: string, tag: string): string[] {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const results: string[] = [];
  let match = regex.exec(xml);
  while (match !== null) {
    results.push(match[1] ?? "");
    match = regex.exec(xml);
  }
  return results;
}

function extractFirstTagBody(xml: string, tag: string): string | undefined {
  return extractAllTagBodies(xml, tag)[0];
}

const CHART_PLOT_TAGS = [
  "c:barChart",
  "c:lineChart",
  "c:pieChart",
  "c:pie3DChart",
  "c:doughnutChart",
  "c:areaChart",
  "c:scatterChart",
  "c:bubbleChart",
  "c:radarChart",
] as const;

function mapPlotTagToType(tag: string): { type: OoxmlChartType; unsupported?: string } {
  if (tag === "c:barChart") return { type: "bar" };
  if (tag === "c:lineChart") return { type: "line" };
  if (tag === "c:pieChart") return { type: "pie" };
  return { type: "unsupported", unsupported: tag.slice(2) };
}

function extractDirectChartTitle(xml: string): string {
  const chartNode = matchBalancedTags(xml, ["c:chart"])[0];
  const scope = chartNode ? chartNode.body : xml;
  const direct = matchBalancedTags(scope, ["c:title", "c:plotArea"]).find(
    (n) => n.tag === "c:title",
  );
  return direct ? extractAllTagBodies(direct.body, "a:t").join("").trim() : "";
}

function extractIndexedPoints<T>(
  block: string | undefined,
  parseVal: (raw: string) => T,
  emptyVal: T,
): T[] {
  if (!block) return [];
  const ptTags = matchBalancedTags(block, ["c:pt"]);
  if (ptTags.length === 0) {
    return extractAllTagBodies(block, "c:v").map((raw) => parseVal(raw.trim()));
  }
  const entries = ptTags.map((pt, fallbackIdx) => {
    const idxAttr = /\bidx="(\d+)"/.exec(pt.attrs)?.[1];
    const idx = idxAttr ? Number.parseInt(idxAttr, 10) : fallbackIdx;
    const raw = extractFirstTagBody(pt.body, "c:v")?.trim() ?? "";
    return { idx, val: parseVal(raw) };
  });
  const maxIdx = entries.reduce((m, e) => Math.max(m, e.idx), -1);
  const out = new Array<T>(maxIdx + 1).fill(emptyVal);
  for (const e of entries) out[e.idx] = e.val;
  return out;
}

function extractNumericPoints(block: string | undefined): number[] {
  return extractIndexedPoints(
    block,
    (raw) => {
      const n = Number.parseFloat(raw);
      return Number.isFinite(n) ? n : Number.NaN;
    },
    Number.NaN,
  );
}

function extractStringPoints(block: string | undefined): string[] {
  return extractIndexedPoints(block, (raw) => decodeXmlEntities(raw), "");
}

function parseSeriesInBlock(blockXml: string, seriesType: OoxmlChartType): OoxmlChartSeries[] {
  const out: OoxmlChartSeries[] = [];
  for (const serXml of extractAllTagBodies(blockXml, "c:ser")) {
    const txBlock = extractFirstTagBody(serXml, "c:tx");
    const name = txBlock ? (extractFirstTagBody(txBlock, "c:v")?.trim() ?? "Series") : "Series";
    const categories = extractStringPoints(extractFirstTagBody(serXml, "c:cat"));
    const yBlock = extractFirstTagBody(serXml, "c:val") ?? extractFirstTagBody(serXml, "c:yVal");
    const values = extractNumericPoints(yBlock);
    const xValues = extractNumericPoints(extractFirstTagBody(serXml, "c:xVal"));
    out.push({
      name: decodeXmlEntities(name),
      categories,
      values,
      seriesType,
      ...(xValues.length > 0 ? { xValues } : {}),
    });
  }
  return out;
}

/**
 * Parses OOXML chart XML (`xl/charts/*.xml` or `word/charts/*.xml`) preserving per-plot types
 * for combo charts, direct chart title only (ignoring axis titles), bar direction/grouping, and
 * flagging unsupported chart kinds explicitly instead of drawing them as bars (#1027).
 */
export function parseOoxmlChartXml(xml: string): OoxmlChart {
  const titleText = extractDirectChartTitle(xml);
  const plotArea = extractFirstTagBody(xml, "c:plotArea") ?? xml;
  const plots = matchBalancedTags(plotArea, CHART_PLOT_TAGS);
  if (plots.length === 0) {
    return {
      type: "unsupported",
      unsupportedType: "unknown",
      ...(titleText ? { title: decodeXmlEntities(titleText) } : {}),
      series: [],
    };
  }
  const first = mapPlotTagToType(plots[0]?.tag ?? "");
  let barDir: string | undefined;
  let grouping: string | undefined;
  const series: OoxmlChartSeries[] = [];
  const isCombo = plots.length > 1;
  for (const plot of plots) {
    const mapped = mapPlotTagToType(plot.tag);
    if (plot.tag === "c:barChart") {
      barDir = /<c:barDir\b[^>]*\bval="([^"]+)"/.exec(plot.body)?.[1];
      grouping = /<c:grouping\b[^>]*\bval="([^"]+)"/.exec(plot.body)?.[1];
    }
    const parsed = parseSeriesInBlock(plot.body, mapped.type);
    if (!isCombo) {
      for (const s of parsed) delete s.seriesType;
    }
    series.push(...parsed);
  }
  return {
    type: first.type,
    ...(first.unsupported ? { unsupportedType: first.unsupported } : {}),
    ...(barDir ? { barDir } : {}),
    ...(grouping ? { grouping } : {}),
    ...(titleText ? { title: decodeXmlEntities(titleText) } : {}),
    series,
  };
}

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
  const blockRegex = /<conditionalFormatting\b([^>]*)>([\s\S]*?)<\/conditionalFormatting>/g;
  let block = blockRegex.exec(sheetXml);
  while (block !== null) {
    const attrs = block[1] ?? "";
    const inner = block[2] ?? "";
    const sqref = /sqref\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1] ?? "";
    const cfRegex = /<cfRule\b([^>]*?)(?:\/>|>([\s\S]*?)<\/cfRule>)/g;
    let cf = cfRegex.exec(inner);
    while (cf !== null) {
      rules.push(parseSingleCfRule(sqref, cf[1] ?? "", cf[2] ?? ""));
      cf = cfRegex.exec(inner);
    }
    block = blockRegex.exec(sheetXml);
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
