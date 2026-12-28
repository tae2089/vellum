import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import type { ChartBounds } from "../../office-chart-geometry.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { type ExtraColor, readExtraColor } from "./theme-color.js";

/** A shape drawn on a chart, placed by fractions of the chart area (`cdr:relSizeAnchor`). */
export interface ChartUserShape {
  x: number;
  y: number;
  /** Fraction of the chart, or points when the anchor gives an absolute size. */
  width: number;
  height: number;
  absolute?: boolean;
  geometry: "rect" | "roundRect" | "ellipse" | "line";
  fill?: ExtraColor;
  line?: ExtraColor;
  lineWidth: number;
  lines: Array<{ text: string; size: number; color: ExtraColor; bold: boolean; align: string }>;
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
      color: { color: "#000000", ...readExtraColor(props?.body) },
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
  const color = readExtraColor(fill?.tag === "a:solidFill" ? fill.body : undefined);
  const line = readExtraColor(outline?.body);
  const geometry: ChartUserShape["geometry"] =
    connector || preset === "line"
      ? "line"
      : preset === "ellipse" || preset === "roundRect"
        ? preset
        : "rect";
  return {
    geometry,
    ...(color.color || color.themeXml ? { fill: color } : {}),
    ...(line.color || line.themeXml ? { line } : {}),
    lineWidth: Number.isFinite(width) ? Math.min(width, 100) : 0.75,
  };
}

/** A picture of the chart's drawing, placed like a shape (#3734). */
export interface ChartUserPicture {
  kind: "picture";
  /** The relationship id of `a:blip` in the drawing part's `.rels`. */
  relId: string;
  rect: Box;
  absolute?: boolean;
  /** The archive path, for hosts that decode pictures when they render. */
  path?: string;
  /** The decoded picture; without it nothing is drawn. */
  image?: CanvasImageSource;
}

export type ChartUserObject = ChartUserShape | ChartUserPicture;
export const isPicture = (object: ChartUserObject): object is ChartUserPicture => "relId" in object;

type Box = Pick<ChartUserShape, "x" | "y" | "width" | "height">;
interface Drawing {
  shapes: ChartUserObject[];
  /** Something of the drawing is left out, so the chart still says so. */
  incomplete: boolean;
}

const OBJECTS = ["cdr:sp", "cdr:cxnSp", "cdr:grpSp", "cdr:pic", "cdr:graphicFrame"];

function pair(xfrm: string, tag: string, x: string, y: string) {
  const header = matchTagBlocks(xfrm, tag)[0]?.header ?? "";
  return { x: Number(getXmlAttr(header, x)), y: Number(getXmlAttr(header, y)) };
}

/** A group member's box: its place among the group's child coordinates, inside the group's. */
function member(body: string, group: string, box: Box): Box | undefined {
  const own = matchBalancedTags(body, ["a:xfrm"])[0];
  const off = pair(own?.body ?? "", "a:off", "x", "y");
  const ext = pair(own?.body ?? "", "a:ext", "cx", "cy");
  const from = pair(group, "a:chOff", "x", "y");
  const span = pair(group, "a:chExt", "cx", "cy");
  if (!own || !(span.x > 0) || !(span.y > 0)) return undefined;
  const flipped = (name: string) => /^(?:1|true)$/.test(getXmlAttr(own.attrs, name) ?? "");
  const width = (ext.x / span.x) * box.width;
  const height = (ext.y / span.y) * box.height;
  const x = box.x + ((off.x - from.x) / span.x) * box.width;
  const y = box.y + ((off.y - from.y) / span.y) * box.height;
  const values = [x, y, width, height];
  if (!values.every(Number.isFinite)) return undefined;
  return {
    x: flipped("flipH") ? x + width : x,
    y: flipped("flipV") ? y + height : y,
    width: flipped("flipH") ? -width : width,
    height: flipped("flipV") ? -height : height,
  };
}

/** The internal picture of a `cdr:pic`; a linked one (`r:link`) is never loaded. */
function embedOf(body: string): string | undefined {
  const blip = /<a:blip\b[^>]*>/.exec(body)?.[0] ?? "";
  return getXmlAttr(blip, "r:embed") || undefined;
}

function readObject(tag: string, body: string, box: Box, out: Drawing) {
  if (out.shapes.length >= MAX_SHAPES) return;
  if (tag === "cdr:sp" || tag === "cdr:cxnSp") {
    const look = appearance(body, tag === "cdr:cxnSp");
    out.shapes.push({ ...box, ...look, lines: paragraphs(body) });
    return;
  }
  const relId = tag === "cdr:pic" ? embedOf(body) : undefined;
  if (tag === "cdr:grpSp") readGroup(body, box, out);
  else if (relId) out.shapes.push({ kind: "picture", relId, rect: box });
  else out.incomplete = true;
}

/** Members keep their places in the group; a turned or mirrored group is left out whole. */
function readGroup(body: string, box: Box, out: Drawing) {
  const properties = matchBalancedTags(body, ["cdr:grpSpPr"])[0]?.body ?? "";
  const xfrm = matchBalancedTags(properties, ["a:xfrm"])[0];
  if (!xfrm || /\b(?:rot="(?!0")|flip[HV]="(?:1|true)")/.test(xfrm.attrs)) {
    out.incomplete = true;
    return;
  }
  for (const child of matchBalancedTags(body, OBJECTS)) {
    const placed = member(child.body, xfrm.body, box);
    if (placed) readObject(child.tag, child.body, placed, out);
    else out.incomplete = true;
  }
}

function anchored(tag: string, anchor: string, out: Drawing) {
  const object = matchBalancedTags(anchor, OBJECTS)[0];
  if (!object) return;
  const from = point(anchor, "cdr:from");
  const absolute = tag === "cdr:absSizeAnchor";
  // Members of a group are placed by fractions of the chart, which an absolute size has not.
  if (absolute && object.tag === "cdr:grpSp") {
    out.incomplete = true;
    return;
  }
  const ext = matchTagBlocks(anchor, "cdr:ext")[0]?.header ?? "";
  const to = point(anchor, "cdr:to");
  const box = {
    x: from.x,
    y: from.y,
    width: absolute ? Number(getXmlAttr(ext, "cx") ?? 0) / 12700 : to.x - from.x,
    height: absolute ? Number(getXmlAttr(ext, "cy") ?? 0) / 12700 : to.y - from.y,
  };
  readObject(object.tag, object.body, box, out);
  const last = out.shapes.at(-1);
  if (absolute && last) last.absolute = true;
}

/** Reads the shapes and text boxes of a chart's `chartDrawing` part (#3393). */
export function parseChartDrawing(drawingXml: string): Drawing {
  const out: Drawing = { shapes: [], incomplete: false };
  const anchors = matchBalancedTags(drawingXml, ["cdr:relSizeAnchor", "cdr:absSizeAnchor"]);
  for (const { tag, body } of anchors) anchored(tag, body, out);
  if (anchors.length > MAX_SHAPES) out.incomplete = true;
  return out;
}

export function parseChartUserShapes(drawingXml: string): ChartUserObject[] {
  return parseChartDrawing(drawingXml).shapes;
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

const INSET = 4;
const fontOf = (line: ChartUserShape["lines"][number]) =>
  `${line.bold ? "700" : "400"} ${line.size}px system-ui, sans-serif`;

/** A paragraph in the rows its width takes, broken at spaces and inside words that are too long. */
function wrapped(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const fits = (value: string) => ctx.measureText(value.trimEnd()).width <= width;
  if (width <= 0 || fits(text)) return [text];
  const rows: string[] = [];
  let row = "";
  for (const word of text.match(/\S+\s*|\s+/g) ?? []) {
    for (const unit of fits(word) ? [word] : Array.from(word)) {
      if (row && !fits(row + unit)) {
        rows.push(row.trimEnd());
        row = "";
      }
      row += unit;
    }
  }
  if (row.trim()) rows.push(row.trimEnd());
  return rows;
}

function writeText(ctx: CanvasRenderingContext2D, shape: ChartUserShape, box: ChartBounds) {
  const rows = shape.lines.flatMap((line) => {
    ctx.font = fontOf(line);
    return wrapped(ctx, line.text, Math.abs(box.width) - INSET * 2).map((text) => ({
      ...line,
      text,
    }));
  });
  const total = rows.reduce((sum, line) => sum + line.size * 1.2, 0);
  let top = box.y + Math.max(0, (box.height - total) / 2);
  ctx.textBaseline = "middle";
  for (const line of rows) {
    ctx.font = fontOf(line);
    ctx.fillStyle = line.color.color ?? "#000000";
    const centered = line.align === "ctr";
    ctx.textAlign = centered ? "center" : line.align === "r" ? "right" : "left";
    const x = centered
      ? box.x + box.width / 2
      : line.align === "r"
        ? box.x + box.width - INSET
        : box.x + INSET;
    ctx.fillText(line.text, x, top + line.size * 0.6);
    top += line.size * 1.2;
  }
}

function boundsOf(box: Box, absolute: boolean | undefined, bounds: ChartBounds): ChartBounds {
  return {
    x: bounds.x + box.x * bounds.width,
    y: bounds.y + box.y * bounds.height,
    width: absolute ? box.width : box.width * bounds.width,
    height: absolute ? box.height : box.height * bounds.height,
  };
}

function drawPicture(
  ctx: CanvasRenderingContext2D,
  picture: ChartUserPicture,
  bounds: ChartBounds,
) {
  // A recorder of PDF commands has no `drawImage`.
  if (!picture.image || typeof ctx.drawImage !== "function") return;
  const { x, y, width, height } = boundsOf(picture.rect, picture.absolute, bounds);
  ctx.drawImage(picture.image, x, y, width, height);
}

export function drawChartUserShapes(
  ctx: CanvasRenderingContext2D,
  shapes: readonly ChartUserObject[],
  bounds: ChartBounds,
): void {
  for (const shape of shapes) {
    if (isPicture(shape)) {
      drawPicture(ctx, shape, bounds);
      continue;
    }
    const box = boundsOf(shape, shape.absolute, bounds);
    ctx.save();
    trace(ctx, shape, box);
    if (shape.fill?.color && shape.geometry !== "line") {
      ctx.fillStyle = shape.fill.color;
      ctx.fill();
    }
    if (shape.line?.color) {
      ctx.strokeStyle = shape.line.color;
      ctx.lineWidth = shape.lineWidth;
      ctx.stroke();
    }
    writeText(ctx, shape, box);
    ctx.restore();
  }
}
