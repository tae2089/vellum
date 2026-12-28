import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { decodeXmlTextWithCdata } from "../docx/docx-xml-utils.js";
import { drawPresetShapePath, resolveLinearGradientFill } from "../pptx/pptx-geometry.js";
import { type PptxTransformMeta, parseTransformMeta } from "../pptx/pptx-style-refs.js";
import { parseGradientFill, parseThemeColors, resolveDrawingColor } from "../pptx/pptx-theme.js";
import {
  positionShapeText,
  readShapeTextBox,
  type ShapeTextBox,
  type ShapeTextRun,
} from "./xlsx-page/shape-text.js";
import type { XlsxSheetShape } from "./xlsx-types.js";

type PlacedRun = ReturnType<typeof positionShapeText>[number];

function drawPictureMarker(
  ctx: CanvasRenderingContext2D,
  run: PlacedRun,
  bitmaps?: ReadonlyMap<string, ImageBitmap | null>,
) {
  const path = run.pictureBullet?.path;
  const image = path && bitmaps?.get(path);
  if (image && image.width > 0 && image.height > 0) {
    const scale = run.fontSize / Math.max(image.width, image.height);
    const w = image.width * scale;
    const h = image.height * scale;
    ctx.drawImage(image, run.x - w / 2, run.y - h / 2, w, h);
  } else ctx.fillText("•", run.x, run.y);
}

const theme = parseThemeColors("");
type Bounds = { x: number; y: number; width: number; height: number };
export interface ShapeStyle extends PptxTransformMeta {
  gradient?: ReturnType<typeof parseGradientFill>;
  textBox?: ShapeTextBox;
}
function readRun(body: string): ShapeTextRun {
  const props = matchTagBlocks(body, "a:rPr")[0];
  const header = props?.header ?? "";
  const size = Number.parseFloat(getXmlAttr(header, "sz") ?? "0") / 75;
  const enabled = (attr: string) => ["1", "true"].includes(getXmlAttr(header, attr) ?? "");
  return {
    text: matchTagBlocks(body, "a:t")
      .map((t) => decodeXmlTextWithCdata(t.body))
      .join(""),
    bold: enabled("b"),
    italic: enabled("i"),
    fontSize: Number.isFinite(size) && size > 0 ? Math.min(512, size) : 12,
    color: props ? (resolveDrawingColor(props.body, theme) ?? undefined) : undefined,
  };
}
/** A line has its own fill paint; exclude its complete element from the shape brush. */
export function xlsxShapeBrushXml(props: string, line = matchTagBlocks(props, "ln")[0]): string {
  const brush = line ? props.slice(0, line.start) + props.slice(line.end) : props;
  return matchTagBlocks(brush, "noFill").length === 0 ? brush : "";
}

export function parseShapeStyle(xml: string, resolveBullet?: (id: string) => string | undefined) {
  const props = matchTagBlocks(xml, "spPr")[0]?.body ?? "";
  const body =
    matchTagBlocks(xml, "xdr:txBody")[0]?.body ?? matchTagBlocks(xml, "txBody")[0]?.body ?? "";
  const textBox = readShapeTextBox(body, readRun, resolveBullet);
  const text = textBox.paragraphs
    .map((para) => para.runs.map((run) => run.text).join(""))
    .join("\n");
  return {
    text,
    textBox,
    gradient: parseGradientFill(xlsxShapeBrushXml(props), theme),
    ...parseTransformMeta(props),
  };
}

export function positionShapeRuns(
  shape: XlsxSheetShape,
  b: Bounds,
  measure: (text: string, size: number, bold: boolean, italic: boolean) => number,
) {
  const box =
    shape.textBox ??
    readShapeTextBox("", () => ({ text: shape.text, fontSize: 12, bold: false, italic: false }));
  return positionShapeText(box, b, measure);
}

function paintGeometry(ctx: CanvasRenderingContext2D, sh: XlsxSheetShape, b: Bounds) {
  const { x, y, width, height } = b;
  const fill = sh.gradient
    ? resolveLinearGradientFill(ctx, sh.gradient, x, y, width, height)
    : sh.fill;
  if (fill) ctx.fillStyle = fill;
  ctx.strokeStyle = sh.stroke ?? "#64748b";
  ctx.lineWidth = 1;
  if (!sh.prstGeom || sh.prstGeom === "rect") {
    if (fill) ctx.fillRect(x, y, width, height);
    ctx.strokeRect(x, y, width, height);
    return;
  }
  drawPresetShapePath(ctx, {
    ...b,
    shapeType: sh.prstGeom === "oval" ? "ellipse" : sh.prstGeom,
    paragraphs: [],
  });
  if (fill) ctx.fill();
  ctx.stroke();
}

export function paintShape(
  ctx: CanvasRenderingContext2D,
  sh: XlsxSheetShape,
  b: Bounds,
  fontStack: string,
  defaultColor: string,
  bulletBitmaps?: ReadonlyMap<string, ImageBitmap | null>,
) {
  const cx = b.x + b.width / 2,
    cy = b.y + b.height / 2;
  ctx.save();
  if (sh.rot) {
    ctx.translate(cx, cy);
    ctx.rotate((sh.rot * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  ctx.save();
  if (sh.flipH || sh.flipV) {
    ctx.translate(cx, cy);
    ctx.scale(sh.flipH ? -1 : 1, sh.flipV ? -1 : 1);
    ctx.translate(-cx, -cy);
  }
  paintGeometry(ctx, sh, b);
  ctx.restore();
  ctx.beginPath();
  ctx.rect(b.x, b.y, b.width, b.height);
  ctx.clip();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const font = (size: number, bold: boolean, italic: boolean) =>
    `${italic ? "italic " : ""}${bold ? "700" : "400"} ${size}px ${fontStack}`;
  const runs = positionShapeRuns(sh, b, (text, size, bold, italic) => {
    ctx.font = font(size, bold, italic);
    return ctx.measureText(text).width;
  });
  for (const run of runs) {
    ctx.fillStyle = run.color ?? defaultColor;
    ctx.font = font(run.fontSize, run.bold, run.italic);
    if (run.pictureBullet) drawPictureMarker(ctx, run, bulletBitmaps);
    else if (run.text) ctx.fillText(run.text, run.x, run.y);
  }
  ctx.restore();
}
