import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { extractSolidFillHex } from "../../office-chart-format.js";
import type { ChartBounds } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";

/** A shape drawn on a chart, placed by fractions of the chart area (`cdr:relSizeAnchor`). */
export interface ChartUserShape {
  x: number;
  y: number;
  /** Fraction of the chart, or points when the anchor gives an absolute size. */
  width: number;
  height: number;
  absolute?: boolean;
  geometry: "rect" | "roundRect" | "ellipse" | "line";
  fill?: string;
  line?: string;
  lineWidth: number;
  lines: Array<{ text: string; size: number; color: string; bold: boolean; align: string }>;
}

const MAX_SHAPES = 200;

function point(anchor: string, tag: string): { x: number; y: number } {
  const body = matchTagBlocks(anchor, tag)[0]?.body ?? "";
  const read = (name: string) => {
    const value = Number.parseFloat(matchTagBlocks(body, name)[0]?.body ?? "");
    return Number.isFinite(value) ? value : 0;
  };
  return { x: read("cdr:x"), y: read("cdr:y") };
}

function paragraphs(shape: string): ChartUserShape["lines"] {
  const body = matchTagBlocks(shape, "cdr:txBody")[0]?.body ?? "";
  return matchBalancedTags(body, ["a:p"]).flatMap(({ body: paragraph }) => {
    const text = matchTagBlocks(paragraph, "a:t")
      .map((node) => decodeXmlEntities(node.body))
      .join("");
    if (!text) return [];
    const run = matchBalancedTags(paragraph, ["a:r"])[0]?.body ?? "";
    const props = matchTagBlocks(run, "a:rPr")[0];
    const size = Number(getXmlAttr(props?.header ?? "", "sz") ?? "1100") / 100;
    const align = getXmlAttr(matchTagBlocks(paragraph, "a:pPr")[0]?.header ?? "", "algn") ?? "l";
    return {
      text,
      size: size > 0 ? size : 11,
      color: extractSolidFillHex(props?.body) ?? "#000000",
      bold: ["1", "true"].includes(getXmlAttr(props?.header ?? "", "b") ?? ""),
      align,
    };
  });
}

function appearance(shape: string, connector: boolean) {
  const spPr = matchTagBlocks(shape, "cdr:spPr")[0]?.body ?? "";
  const preset = getXmlAttr(matchTagBlocks(spPr, "a:prstGeom")[0]?.header ?? "", "prst");
  const outline = matchBalancedTags(spPr, ["a:ln"])[0];
  const fill = matchBalancedTags(spPr, ["a:solidFill", "a:noFill", "a:ln"]).find(
    (node) => node.tag !== "a:ln",
  );
  const width = Number(getXmlAttr(outline?.attrs ?? "", "w") ?? "9525") / 12700;
  const color = fill?.tag === "a:solidFill" ? extractSolidFillHex(fill.body) : undefined;
  const line = extractSolidFillHex(outline?.body);
  const geometry: ChartUserShape["geometry"] =
    connector || preset === "line"
      ? "line"
      : preset === "ellipse" || preset === "roundRect"
        ? preset
        : "rect";
  return {
    geometry,
    ...(color ? { fill: color } : {}),
    ...(line ? { line } : {}),
    lineWidth: Number.isFinite(width) ? Math.min(width, 100) : 0.75,
  };
}

function anchored(tag: string, anchor: string): ChartUserShape[] {
  const shape = matchBalancedTags(anchor, ["cdr:sp", "cdr:cxnSp"])[0];
  if (!shape) return [];
  const from = point(anchor, "cdr:from");
  const absolute = tag === "cdr:absSizeAnchor";
  const ext = matchTagBlocks(anchor, "cdr:ext")[0]?.header ?? "";
  const to = point(anchor, "cdr:to");
  return [
    {
      x: from.x,
      y: from.y,
      width: absolute ? Number(getXmlAttr(ext, "cx") ?? 0) / 12700 : to.x - from.x,
      height: absolute ? Number(getXmlAttr(ext, "cy") ?? 0) / 12700 : to.y - from.y,
      ...(absolute ? { absolute: true } : {}),
      ...appearance(shape.body, shape.tag === "cdr:cxnSp"),
      lines: paragraphs(shape.body),
    },
  ];
}

/** Reads the shapes and text boxes of a chart's `chartDrawing` part (#3393). */
export function parseChartUserShapes(drawingXml: string): ChartUserShape[] {
  return matchBalancedTags(drawingXml, ["cdr:relSizeAnchor", "cdr:absSizeAnchor"])
    .slice(0, MAX_SHAPES)
    .flatMap(({ tag, body }) => anchored(tag, body));
}

function trace(ctx: CanvasRenderingContext2D, shape: ChartUserShape, box: ChartBounds) {
  const { x, y, width: w, height: h } = box;
  ctx.beginPath();
  if (shape.geometry === "line") {
    ctx.moveTo(x, y);
    ctx.lineTo(x + w, y + h);
  } else if (shape.geometry === "ellipse") {
    ctx.ellipse(x + w / 2, y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
  } else if (shape.geometry === "roundRect" && typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, Math.min(Math.abs(w), Math.abs(h)) * 0.16);
  } else {
    ctx.rect(x, y, w, h);
  }
}

function writeText(ctx: CanvasRenderingContext2D, shape: ChartUserShape, box: ChartBounds) {
  const total = shape.lines.reduce((sum, line) => sum + line.size * 1.2, 0);
  let top = box.y + Math.max(0, (box.height - total) / 2);
  ctx.textBaseline = "middle";
  for (const line of shape.lines) {
    ctx.font = `${line.bold ? "700" : "400"} ${line.size}px system-ui, sans-serif`;
    ctx.fillStyle = line.color;
    const centered = line.align === "ctr";
    ctx.textAlign = centered ? "center" : line.align === "r" ? "right" : "left";
    const x = centered
      ? box.x + box.width / 2
      : line.align === "r"
        ? box.x + box.width - 4
        : box.x + 4;
    ctx.fillText(line.text, x, top + line.size * 0.6);
    top += line.size * 1.2;
  }
}

export function drawChartUserShapes(
  ctx: CanvasRenderingContext2D,
  shapes: readonly ChartUserShape[],
  bounds: ChartBounds,
): void {
  for (const shape of shapes) {
    const box = {
      x: bounds.x + shape.x * bounds.width,
      y: bounds.y + shape.y * bounds.height,
      width: shape.absolute ? shape.width : shape.width * bounds.width,
      height: shape.absolute ? shape.height : shape.height * bounds.height,
    };
    ctx.save();
    trace(ctx, shape, box);
    if (shape.fill && shape.geometry !== "line") {
      ctx.fillStyle = shape.fill;
      ctx.fill();
    }
    if (shape.line) {
      ctx.strokeStyle = shape.line;
      ctx.lineWidth = shape.lineWidth;
      ctx.stroke();
    }
    writeText(ctx, shape, box);
    ctx.restore();
  }
}
