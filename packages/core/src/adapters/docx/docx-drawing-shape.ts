import { drawPresetShapePath, resolveLinearGradientFill } from "../pptx/pptx-geometry.js";
import { type PptxTransformMeta, parseTransformMeta } from "../pptx/pptx-style-refs.js";
import { parseGradientFill, parseThemeColors } from "../pptx/pptx-theme.js";
import type { LayoutShape } from "./docx-layout-types.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

const theme = parseThemeColors("");
export interface ShapeProperties extends PptxTransformMeta {
  gradient?: ReturnType<typeof parseGradientFill>;
  textAlign?: CanvasTextAlign;
  vertical?: boolean;
  strokeWidth?: number;
}
export function shapeProperties(props: string, body: string): ShapeProperties {
  const ln = matchTagBlocks(props, "a:ln")[0];
  const strokeWidth = Number.parseFloat(getXmlAttr(ln?.header ?? "", "w") ?? "12700") / 12700;
  const jc = matchTagBlocks(body, "w:jc")[0];
  const align = getXmlAttr(jc?.header ?? "", "w:val");
  const textProps = matchTagBlocks(body, "wps:bodyPr")[0];
  const vert = getXmlAttr(textProps?.header ?? "", "vert");
  return {
    ...parseTransformMeta(props),
    gradient: parseGradientFill(props, theme),
    textAlign:
      align === "center" ? "center" : align === "right" || align === "end" ? "right" : "left",
    vertical: vert === "eaVert" || vert === "vert" || vert === "wordArtVert",
    strokeWidth: Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth : 1,
  };
}
function paintLabel(ctx: CanvasRenderingContext2D, sh: LayoutShape, text: string) {
  const { x, y, width, height } = sh;
  ctx.fillStyle = "#0f172a";
  ctx.font = "400 10px sans-serif";
  ctx.textBaseline = "middle";
  if (sh.vertical) {
    ctx.textAlign = "center";
    const chars = Array.from(text);
    const step = Math.min(12, height / chars.length);
    const top = y + (height - step * chars.length) / 2;
    chars.forEach((char, i) => {
      ctx.fillText(char, x + width / 2, top + (i + 0.5) * step, width);
    });
  } else {
    ctx.textAlign = sh.textAlign ?? "left";
    const inset = Math.min(width / 4, 8);
    const px =
      ctx.textAlign === "center" ? width / 2 : ctx.textAlign === "right" ? width - inset : inset;
    ctx.fillText(text, x + px, y + height / 2, width - 2 * inset);
  }
}
function paintPath(ctx: CanvasRenderingContext2D, sh: LayoutShape) {
  const { x, y, width, height, shapeType } = sh;
  ctx.beginPath();
  if (shapeType === "line" || shapeType === "straightConnector1") {
    ctx.moveTo(x, y);
    ctx.lineTo(x + width, y + height);
    ctx.strokeStyle = sh.stroke ?? sh.fill ?? "#000000";
    ctx.stroke();
    return;
  }
  drawPresetShapePath(ctx, { x, y, width, height, shapeType, paragraphs: [] });
  const fill = sh.gradient
    ? resolveLinearGradientFill(ctx, sh.gradient, x, y, width, height)
    : sh.fill;
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (sh.stroke) {
    ctx.strokeStyle = sh.stroke;
    ctx.stroke();
  }
}
export function drawShape(ctx: CanvasRenderingContext2D, sh: LayoutShape) {
  const cx = sh.x + sh.width / 2,
    cy = sh.y + sh.height / 2;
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
  ctx.lineWidth = sh.strokeWidth ?? 1;
  paintPath(ctx, sh);
  ctx.restore();
  if (sh.text && !sh.lines) paintLabel(ctx, sh, sh.text);
  ctx.restore();
}
