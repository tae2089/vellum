import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { type PptxThemeColors, resolveDrawingColor } from "../pptx-theme.js";

export interface PptxShadow {
  color: string;
  offsetX: number;
  offsetY: number;
  blur: number;
}

export function parseOuterShadow(xml: string, theme: PptxThemeColors): PptxShadow | undefined {
  const node = matchTagBlocks(xml, "a:outerShdw")[0];
  if (!node) return;
  const color = resolveDrawingColor(node.body, theme);
  if (!color) return;
  const attr = (key: string) => {
    const n = Number(getXmlAttr(node.header, key));
    return Number.isFinite(n) ? n : 0;
  };
  const distance = Math.max(0, attr("dist")) / 12700;
  const angle = (attr("dir") * Math.PI) / 10800000;
  return {
    color,
    offsetX: distance * Math.cos(angle),
    offsetY: distance * Math.sin(angle),
    blur: Math.max(0, attr("blurRad")) / 12700,
  };
}

export function withPptxShapeShadow(
  ctx: CanvasRenderingContext2D,
  box: { shadow?: PptxShadow },
  draw: () => void,
): void {
  const shadow = box.shadow;
  if (!shadow) {
    draw();
    return;
  }
  ctx.save();
  try {
    const matrix = typeof ctx.getTransform === "function" ? ctx.getTransform() : undefined;
    // Canvas shadows are expressed in device coordinates, unlike path geometry.
    const { a, b, c, d } = matrix ?? { a: 1, b: 0, c: 0, d: 1 };
    ctx.shadowColor = shadow.color;
    ctx.shadowOffsetX = a * shadow.offsetX + c * shadow.offsetY;
    ctx.shadowOffsetY = b * shadow.offsetX + d * shadow.offsetY;
    ctx.shadowBlur = Math.min(512, shadow.blur * Math.hypot(a, b));
    draw();
  } finally {
    ctx.restore();
  }
}
