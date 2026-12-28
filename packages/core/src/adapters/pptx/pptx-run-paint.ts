import { getXmlAttr } from "../docx/docx-xml.js";
import { findDirectXmlChildren } from "./pptx-font-utils.js";
import { resolveLinearGradientFill } from "./pptx-geometry.js";
import { type PptxThemeColors, parseGradientFill, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxRun } from "./pptx-types.js";

export interface RunPaint {
  smallCaps?: boolean;
  noFill?: boolean;
  gradient?: ReturnType<typeof parseGradientFill>;
  outline?: { width: number; color: string };
  underline?: string;
  underlineColor?: string;
  /** `strike="dblStrike"`; a single line needs no paint. */
  strike?: "dbl";
}
function readOutline(attrs: string, body: string, theme: PptxThemeColors) {
  if (body.includes("<a:noFill")) return;
  const width = Number.parseFloat(getXmlAttr(attrs, "w") ?? "12700") / 12700;
  const color = resolveDrawingColor(body, theme);
  return color && width > 0 && Number.isFinite(width) ? { width, color } : undefined;
}
export function readRunPaint(
  header: string,
  body: string,
  theme: PptxThemeColors,
): Pick<PptxRun, "paint"> {
  const paint: RunPaint = {};
  if (getXmlAttr(header, "cap") === "small") paint.smallCaps = true;
  const u = getXmlAttr(header, "u");
  if (u && ["wavy", "wavyDbl", "wavyHeavy", "dbl"].includes(u)) paint.underline = u;
  if (getXmlAttr(header, "strike") === "dblStrike") paint.strike = "dbl";
  for (const node of findDirectXmlChildren(body)) {
    if (node.tag === "a:noFill") paint.noFill = true;
    if (node.tag === "a:gradFill")
      paint.gradient = parseGradientFill(`<a:gradFill>${node.body}</a:gradFill>`, theme);
    if (node.tag === "a:uFill")
      paint.underlineColor = resolveDrawingColor(node.body, theme) ?? undefined;
    if (node.tag === "a:ln") paint.outline = readOutline(node.attrs, node.body, theme);
  }
  return Object.keys(paint).length ? { paint } : {};
}

/** The run's own paint over the list level's; its own fill replaces an inherited gradient. */
export function inheritRunPaint(
  own: RunPaint | undefined,
  inherited: RunPaint | undefined,
  hasOwnColor: boolean,
  hasOwnStrike = false,
): Pick<PptxRun, "paint"> {
  const base = { ...inherited };
  if (hasOwnStrike) delete base.strike;
  if (hasOwnColor || own?.gradient || own?.noFill) {
    delete base.gradient;
    delete base.noFill;
  }
  const paint = { ...base, ...own };
  return Object.keys(paint).length ? { paint } : {};
}

export function appendRunText(runs: PptxRun[], style: Omit<PptxRun, "text">, text: string) {
  if (!text) return;
  if (!style.paint?.smallCaps) {
    runs.push({ text, ...style });
    return;
  }
  for (const chunk of text.split(/(\p{Ll}+)/u)) {
    if (!chunk) continue;
    const upper = chunk.toUpperCase();
    runs.push({
      ...style,
      text: upper,
      fontSize: upper === chunk ? style.fontSize : style.fontSize * 0.8,
    });
  }
}

export function paintTextFill(
  ctx: CanvasRenderingContext2D,
  run: PptxRun,
  x: number,
  y: number,
  w: number,
  sz: number,
) {
  const gradient = run.paint?.gradient;
  ctx.fillStyle = gradient ? resolveLinearGradientFill(ctx, gradient, x, y - sz, w, sz) : run.color;
  if (run.paint?.outline) {
    ctx.lineWidth = run.paint.outline.width;
    ctx.strokeStyle = run.paint.outline.color;
  }
}
export function paintGlyph(
  ctx: CanvasRenderingContext2D,
  paint: RunPaint | undefined,
  text: string,
  x: number,
  y: number,
) {
  if (!paint?.noFill) ctx.fillText(text, x, y);
  if (paint?.outline) ctx.strokeText(text, x, y);
}

export function paintUnderline(
  ctx: CanvasRenderingContext2D,
  run: PptxRun,
  x: number,
  baseline: number,
  w: number,
  sz: number,
) {
  const y = baseline + Math.max(1.2, sz * 0.14);
  const thickness = Math.max(0.75, sz * 0.06);
  const kind = run.paint?.underline;
  const color = run.paint?.underlineColor ?? run.color;
  ctx.fillStyle = color;
  if (kind === "wavy" || kind === "wavyDbl" || kind === "wavyHeavy") {
    ctx.strokeStyle = color;
    ctx.lineWidth = kind === "wavyHeavy" ? thickness * 1.5 : thickness;
    const step = thickness * 2;
    const count = Math.min(4096, Math.ceil(w / step));
    for (let row = 0; row < (kind === "wavyDbl" ? 2 : 1); row++) {
      const cy = y + row * thickness * 3;
      ctx.beginPath();
      ctx.moveTo(x, cy);
      for (let i = 0; i < count; i++) {
        ctx.quadraticCurveTo(
          x + (i + 0.5) * step,
          cy + (i % 2 === 0 ? 2 : -2) * thickness,
          x + Math.min(w, (i + 1) * step),
          cy,
        );
      }
      ctx.stroke();
    }
    return;
  }
  ctx.fillRect(x, y, w, thickness);
  if (kind === "dbl") ctx.fillRect(x, y + 2 * thickness, w, thickness);
}
