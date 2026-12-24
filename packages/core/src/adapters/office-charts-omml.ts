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

export type OmmlNode =
  | { kind: "run"; text: string }
  | { kind: "fraction"; numerator: OmmlNode[]; denominator: OmmlNode[] }
  | { kind: "sup"; base: OmmlNode[]; exponent: OmmlNode[] }
  | { kind: "sub"; base: OmmlNode[]; subscript: OmmlNode[] }
  | { kind: "radical"; degree?: OmmlNode[]; body: OmmlNode[] };

export interface XlsxConditionalRule {
  sqref: string;
  type: "colorScale" | "dataBar";
  colors: string[];
  minValue?: number;
  maxValue?: number;
}

export type PptxPresetShapeType = "rect" | "roundRect" | "ellipse" | "triangle" | "rightArrow";

const CHART_PALETTE = ["#2563eb", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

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

function extractNumericPoints(block: string | undefined): number[] {
  if (!block) return [];
  return extractAllTagBodies(block, "c:v")
    .map((raw) => Number.parseFloat(raw.trim()))
    .filter((n) => Number.isFinite(n));
}

function extractStringPoints(block: string | undefined): string[] {
  if (!block) return [];
  return extractAllTagBodies(block, "c:v").map((raw) => decodeXmlEntities(raw.trim()));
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

function renderBarChart(
  ctx: CanvasRenderingContext2D,
  chart: OoxmlChart,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const maxVal = Math.max(1, ...chart.series.flatMap((s) => s.values));
  const count = Math.max(1, ...chart.series.map((s) => s.values.length));
  const seriesCount = Math.max(1, chart.series.length);
  const groupW = w / count;
  const barW = Math.max(2, (groupW * 0.72) / seriesCount);

  for (let i = 0; i < count; i++) {
    for (let s = 0; s < chart.series.length; s++) {
      const val = chart.series[s]?.values[i] ?? 0;
      const barH = Math.max(0, (val / maxVal) * h);
      ctx.fillStyle = CHART_PALETTE[s % CHART_PALETTE.length] ?? "#2563eb";
      const bx = x + i * groupW + groupW * 0.14 + s * barW;
      ctx.fillRect(bx, y + h - barH, barW, barH);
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
  const maxVal = Math.max(1, ...chart.series.flatMap((s) => s.values));
  for (let s = 0; s < chart.series.length; s++) {
    const values = chart.series[s]?.values ?? [];
    if (values.length === 0) continue;
    const stepX = values.length > 1 ? w / (values.length - 1) : 0;
    ctx.strokeStyle = CHART_PALETTE[s % CHART_PALETTE.length] ?? "#2563eb";
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < values.length; i++) {
      const px = x + i * stepX;
      const py = y + h - ((values[i] ?? 0) / maxVal) * h;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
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
  const values = chart.series[0]?.values ?? [];
  const total = values.reduce((acc, v) => acc + Math.max(0, v), 0);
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

function parseOmmlToken(tag: string, body: string): OmmlNode | null {
  if (tag === "r") {
    const text = extractAllTagBodies(body, "m:t").join("");
    return text ? { kind: "run", text: decodeXmlEntities(text) } : null;
  }
  if (tag === "f") {
    return {
      kind: "fraction",
      numerator: parseOmmlSequence(extractFirstTagBody(body, "m:num") ?? ""),
      denominator: parseOmmlSequence(extractFirstTagBody(body, "m:den") ?? ""),
    };
  }
  if (tag === "sSup") {
    return {
      kind: "sup",
      base: parseOmmlSequence(extractFirstTagBody(body, "m:e") ?? ""),
      exponent: parseOmmlSequence(extractFirstTagBody(body, "m:sup") ?? ""),
    };
  }
  if (tag === "sSub") {
    return {
      kind: "sub",
      base: parseOmmlSequence(extractFirstTagBody(body, "m:e") ?? ""),
      subscript: parseOmmlSequence(extractFirstTagBody(body, "m:sub") ?? ""),
    };
  }
  if (tag === "rad") {
    const degXml = extractFirstTagBody(body, "m:deg");
    return {
      kind: "radical",
      ...(degXml?.trim() ? { degree: parseOmmlSequence(degXml) } : {}),
      body: parseOmmlSequence(extractFirstTagBody(body, "m:e") ?? ""),
    };
  }
  return null;
}

function parseOmmlSequence(xml: string): OmmlNode[] {
  const nodes: OmmlNode[] = [];
  const tokenRegex = /<m:(f|sSup|sSub|rad|r)(?:\s[^>]*)?>([\s\S]*?)<\/m:\1>/g;
  let match = tokenRegex.exec(xml);
  while (match !== null) {
    const parsed = parseOmmlToken(match[1] ?? "", match[2] ?? "");
    if (parsed) nodes.push(parsed);
    match = tokenRegex.exec(xml);
  }
  return nodes;
}

/** Parses lightweight `m:oMath` OMML XML into an AST of runs, fractions, scripts, and radicals. */
export function parseOmmlMath(xml: string): OmmlNode[] {
  const inner = extractFirstTagBody(xml, "m:oMath") ?? xml;
  return parseOmmlSequence(inner);
}

/** Converts parsed OMML nodes into a human-readable linear text representation. */
export function formatOmmlToPlainText(nodes: OmmlNode[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case "run":
          return node.text;
        case "fraction":
          return `(${formatOmmlToPlainText(node.numerator)}/${formatOmmlToPlainText(node.denominator)})`;
        case "sup":
          return `${formatOmmlToPlainText(node.base)}^${formatOmmlToPlainText(node.exponent)}`;
        case "sub":
          return `${formatOmmlToPlainText(node.base)}_${formatOmmlToPlainText(node.subscript)}`;
        case "radical": {
          const deg = node.degree ? `${formatOmmlToPlainText(node.degree)}` : "";
          return `${deg}√(${formatOmmlToPlainText(node.body)})`;
        }
        default:
          return "";
      }
    })
    .join("");
}

/** Parses XLSX `<conditionalFormatting>` rules for `colorScale` and `dataBar`. */
export function parseConditionalFormatting(sheetXml: string): XlsxConditionalRule[] {
  const rules: XlsxConditionalRule[] = [];
  const blockRegex = /<conditionalFormatting\b([^>]*)>([\s\S]*?)<\/conditionalFormatting>/g;
  let block = blockRegex.exec(sheetXml);
  while (block !== null) {
    const attrs = block[1] ?? "";
    const inner = block[2] ?? "";
    const sqref = /sqref="([^"]+)"/.exec(attrs)?.[1] ?? "";
    const cfRules = extractAllTagBodies(inner, "cfRule");
    for (const ruleBody of cfRules) {
      const colors = [...ruleBody.matchAll(/rgb="([0-9A-Fa-f]{6,8})"/g)].map(
        (m) => `#${(m[1] ?? "").slice(-6)}`,
      );
      if (/<colorScale[\s>]/.test(ruleBody)) {
        rules.push({ sqref, type: "colorScale", colors });
      } else if (/<dataBar[\s>]/.test(ruleBody)) {
        rules.push({ sqref, type: "dataBar", colors });
      }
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
