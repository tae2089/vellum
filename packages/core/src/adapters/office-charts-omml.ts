import { decodeXmlEntities } from "./docx/docx-xml.js";
import { formatOmmlToPlainText, type OmmlNode, parseOmmlMath } from "./office-omml.js";
import { matchBalancedTags } from "./office-xml-balance.js";

export type { OmmlNode };
export { formatOmmlToPlainText, parseOmmlMath };

export type OoxmlChartType = "bar" | "line" | "pie";

export interface OoxmlChartSeries {
  name: string;
  categories: string[];
  values: number[];
}

export interface OoxmlChart {
  type: OoxmlChartType;
  title?: string;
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

const CHART_PALETTE = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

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

function detectChartType(xml: string): OoxmlChartType {
  if (/<c:lineChart[\s>]/.test(xml)) return "line";
  if (/<c:pieChart[\s>]/.test(xml)) return "pie";
  return "bar";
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

/** Parses OOXML chart XML (`xl/charts/*.xml` or `word/charts/*.xml`) for bar, line, and pie charts. */
export function parseOoxmlChartXml(xml: string): OoxmlChart {
  const type = detectChartType(xml);
  const titleBlock = extractFirstTagBody(xml, "c:title");
  const titleText = titleBlock ? extractAllTagBodies(titleBlock, "a:t").join("").trim() : "";

  const series: OoxmlChartSeries[] = [];
  for (const serXml of extractAllTagBodies(xml, "c:ser")) {
    const txBlock = extractFirstTagBody(serXml, "c:tx");
    const name = txBlock ? (extractFirstTagBody(txBlock, "c:v")?.trim() ?? "Series") : "Series";
    const categories = extractStringPoints(extractFirstTagBody(serXml, "c:cat"));
    const values = extractNumericPoints(extractFirstTagBody(serXml, "c:val"));
    series.push({ name: decodeXmlEntities(name), categories, values });
  }

  return {
    type,
    ...(titleText ? { title: decodeXmlEntities(titleText) } : {}),
    series,
  };
}

function chartValueRange(chart: OoxmlChart): { minVal: number; maxVal: number } {
  const nums = chart.series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const minVal = Math.min(0, ...nums);
  const maxVal = Math.max(0, ...nums);
  if (maxVal === minVal) return { minVal: 0, maxVal: 1 };
  return { minVal, maxVal };
}

function renderBarChart(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const { minVal, maxVal } = chartValueRange(chart);
  const span = maxVal - minVal;
  const zeroY = y + (maxVal / span) * h;
  if (minVal < 0) {
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, zeroY);
    ctx.lineTo(x + w, zeroY);
    ctx.stroke();
  }
  const count = Math.max(1, ...chart.series.map((s) => s.values.length));
  const seriesCount = Math.max(1, chart.series.length);
  const groupW = w / count;
  const barW = Math.max(2, (groupW * 0.72) / seriesCount);

  for (let i = 0; i < count; i++) {
    for (let s = 0; s < chart.series.length; s++) {
      const val = chart.series[s]?.values[i];
      if (val === undefined || !Number.isFinite(val)) continue;
      const barH = (Math.abs(val) / span) * h;
      ctx.fillStyle = CHART_PALETTE[s % CHART_PALETTE.length] ?? "#2563eb";
      const bx = x + i * groupW + groupW * 0.14 + s * barW;
      const by = val >= 0 ? zeroY - barH : zeroY;
      ctx.fillRect(bx, by, barW, barH);
    }
  }
}

function renderLineChart(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const { minVal, maxVal } = chartValueRange(chart);
  const span = maxVal - minVal;
  for (let s = 0; s < chart.series.length; s++) {
    const values = chart.series[s]?.values ?? [];
    if (values.length === 0) continue;
    const stepX = values.length > 1 ? w / (values.length - 1) : 0;
    ctx.strokeStyle = CHART_PALETTE[s % CHART_PALETTE.length] ?? "#2563eb";
    ctx.lineWidth = 2;
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v === undefined || !Number.isFinite(v)) {
        started = false;
        continue;
      }
      const px = x + i * stepX;
      const py = y + ((maxVal - v) / span) * h;
      if (!started) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
      started = true;
    }
    ctx.stroke();
  }
}

function renderPieChart(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const values = (chart.series[0]?.values ?? []).map((v) =>
    Number.isFinite(v) ? Math.max(0, v) : 0,
  );
  const total = values.reduce((acc, v) => acc + v, 0);
  if (total <= 0) return;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const radius = Math.max(8, Math.min(w, h) / 2 - 4);
  let angle = -Math.PI / 2;

  for (let i = 0; i < values.length; i++) {
    const slice = (Math.max(0, values[i] ?? 0) / total) * Math.PI * 2;
    ctx.fillStyle = CHART_PALETTE[i % CHART_PALETTE.length] ?? "#2563eb";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, radius, angle, angle + slice);
    ctx.closePath();
    ctx.fill();
    angle += slice;
  }
}

/** Renders a parsed OOXML chart onto a 2D Canvas rectangle. */
export function renderOoxmlChartToCanvas(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  const padTop = chart.title ? 24 : 12;
  const plotX = bounds.x + 16;
  const plotY = bounds.y + padTop;
  const plotW = Math.max(20, bounds.width - 32);
  const plotH = Math.max(20, bounds.height - padTop - 16);

  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 1;
  ctx.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);

  if (chart.title) {
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(chart.title, bounds.x + bounds.width / 2, bounds.y + 15);
    ctx.textAlign = "left";
  }

  if (chart.type === "pie") renderPieChart(ctx, chart, plotX, plotY, plotW, plotH);
  else if (chart.type === "line") renderLineChart(ctx, chart, plotX, plotY, plotW, plotH);
  else renderBarChart(ctx, chart, plotX, plotY, plotW, plotH);
  ctx.restore();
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
