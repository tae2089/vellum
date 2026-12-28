import { graphemes } from "../../graphemes.js";
import type { LayoutLine } from "./docx-layout.js";
import { estimateTextWidth, getEffectiveFontSize, getRunDisplayText } from "./docx-metrics.js";
import { canvasBidiOverride } from "./docx-para/bidi-override.js";
import { isAtomicDocxRun, paintEastAsianBox } from "./docx-para/east-asian-layout.js";
import { strokeDocxRunBorder } from "./docx-para/edge-stroke.js";
import { docxShadingFill } from "./docx-para/shading-pattern.js";
import { smallCapsSpans } from "./docx-para/small-caps.js";
import { textGradientPaint } from "./docx-table/text-gradient.js";

const UNDERLINE_DASH_MAP = new Map<string, number[]>([
  ["dotted", [1.5, 2]],
  ["dottedheavy", [1.5, 2]],
  ["dash", [4.5, 2.5]],
  ["dashedheavy", [4.5, 2.5]],
  ["dotdash", [4.5, 2, 1.5, 2]],
]);

function drawWavePath(ctx: CanvasRenderingContext2D, rx: number, uy: number, width: number): void {
  for (let x = 0; x <= width; x += 4) {
    const wy = uy + (Math.floor(x / 4) % 2 === 0 ? -1 : 1);
    if (x === 0) ctx.moveTo(rx + x, wy);
    else ctx.lineTo(rx + x, wy);
  }
}

function drawHorizontalUnderline(
  ctx: CanvasRenderingContext2D,
  rx: number,
  uy: number,
  width: number,
  lw: number,
  uStyle: string | undefined,
): void {
  ctx.save();
  ctx.lineWidth = uStyle === "thick" ? lw * 1.9 : lw;
  const dash = uStyle ? UNDERLINE_DASH_MAP.get(uStyle) : undefined;
  if (dash) ctx.setLineDash(dash);
  ctx.beginPath();
  if (uStyle === "wave" || uStyle === "wavyheavy") {
    drawWavePath(ctx, rx, uy, width);
  } else {
    ctx.moveTo(rx, uy);
    ctx.lineTo(rx + width, uy);
    if (uStyle === "double") {
      const gap = Math.max(1.8, lw * 2.1);
      ctx.moveTo(rx, uy + gap);
      ctx.lineTo(rx + width, uy + gap);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawWordLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  width: number,
  lw: number,
  style: LayoutLine["runs"][number]["style"],
) {
  const scale = (style.charScalePct ?? 100) / 100;
  const spacing = style.charSpacingPt ?? 0;
  const tokens = text.match(/\S+|\s+/gu) ?? [];
  const widths = tokens.map((t) => ctx.measureText(t).width * scale + t.length * spacing);
  const total = widths.reduce((a, b) => a + b, 0);
  if (total <= 0) return;
  for (const [i, token] of tokens.entries()) {
    const advance = (widths[i] * width) / total;
    if (/\S/u.test(token)) drawHorizontalUnderline(ctx, x, y, advance, lw, undefined);
    x += advance;
  }
}

/** Draws underline variants/colors, single/double strikethrough, and emphasis marks (#1217, #1708). */
export function drawRunDecoration(
  ctx: CanvasRenderingContext2D,
  rx: number,
  baselineY: number,
  width: number,
  style: LayoutLine["runs"][number]["style"],
  isLink: boolean,
  text = "",
): void {
  const effSize = getEffectiveFontSize(style);
  const lw = Math.max(0.75, effSize / 16);
  if (style.underline || isLink) {
    ctx.strokeStyle = isLink ? "#2563eb" : (style.underlineColor ?? style.color);
    const y = baselineY + Math.max(1.2, effSize * 0.14);
    if (style.underlineStyle === "words" && text)
      drawWordLines(ctx, getRunDisplayText(text, style), rx, y, width, lw, style);
    else drawHorizontalUnderline(ctx, rx, y, width, lw, style.underlineStyle);
  }
  if (style.strike || style.doubleStrike) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = lw;
    const midY = baselineY - effSize * 0.28;
    ctx.beginPath();
    if (style.doubleStrike) {
      ctx.moveTo(rx, midY - Math.max(1.1, lw * 1.1));
      ctx.lineTo(rx + width, midY - Math.max(1.1, lw * 1.1));
      ctx.moveTo(rx, midY + Math.max(1.1, lw * 1.1));
      ctx.lineTo(rx + width, midY + Math.max(1.1, lw * 1.1));
    } else {
      ctx.moveTo(rx, midY);
      ctx.lineTo(rx + width, midY);
    }
    ctx.stroke();
  }
}

export { drawParagraphBoxes } from "./docx-paragraph-borders.js";

function drawEmphasisComma(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  // A rounded head with a descending, tapered tail; independent of the document font.
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  ctx.moveTo(-0.7, -0.45);
  ctx.bezierCurveTo(-0.7, -1.45, 1.05, -1.45, 0.93, -0.18);
  ctx.bezierCurveTo(0.85, 0.68, 0.12, 1.09, -0.5, 1.2);
  ctx.bezierCurveTo(-0.12, 0.77, 0.13, 0.31, 0.06, 0.19);
  ctx.bezierCurveTo(-0.31, 0.38, -0.7, 0.08, -0.7, -0.45);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawEmphasisMarks(
  ctx: CanvasRenderingContext2D,
  text: string,
  rx: number,
  ry: number,
  effSize: number,
  style: LayoutLine["runs"][number]["style"],
): void {
  const em = style.emphasisMark;
  if (!em) return;
  const scale = style.charScalePct && style.charScalePct > 0 ? style.charScalePct / 100 : 1;
  const spacing = style.charSpacingPt ?? 0;
  let cx = rx;
  ctx.save();
  ctx.fillStyle = style.color;
  ctx.strokeStyle = style.color;
  ctx.lineWidth = 0.7;
  const r = Math.max(1.1, effSize * 0.1);
  const my = em === "underdot" ? ry + effSize * 0.25 : ry - effSize * 0.92;
  for (const ch of text) {
    const adv = ctx.measureText(ch).width * scale + spacing;
    if (ch.trim()) {
      const mx = cx + adv / 2;
      ctx.beginPath();
      if (em === "circle") {
        ctx.arc(mx, my, r * 1.15, 0, Math.PI * 2);
        ctx.stroke();
      } else if (em === "comma") {
        drawEmphasisComma(ctx, mx, my, r);
      } else {
        ctx.arc(mx, my, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    cx += adv;
  }
  ctx.restore();
}

function drawScaledOrSpacedText(
  ctx: CanvasRenderingContext2D,
  display: string,
  rx: number,
  ry: number,
  scaleX: number,
  spacing: number,
  style: LayoutLine["runs"][number]["style"],
): void {
  const draw = (text: string, x: number, y: number) => {
    const visual = canvasBidiOverride(text, style.directionOverride);
    if (style.outline) ctx.strokeText(visual, x, y);
    else ctx.fillText(visual, x, y);
  };
  if (scaleX === 1 && spacing === 0) {
    draw(display, rx, ry);
    return;
  }
  ctx.save();
  ctx.translate(rx, ry);
  if (scaleX !== 1) ctx.scale(scaleX, 1);
  if (spacing === 0) {
    draw(display, 0, 0);
  } else {
    let localX = 0;
    const units = graphemes(display);
    for (const ch of style.directionOverride?.direction === "rtl" ? [...units].reverse() : units) {
      draw(ch, localX, 0);
      localX += ctx.measureText(ch).width + spacing / scaleX;
    }
  }
  ctx.restore();
}

function drawRubyBaseSpans(
  ctx: CanvasRenderingContext2D,
  spans: ReturnType<typeof smallCapsSpans>,
  x: number,
  y: number,
  scale: number,
  spacing: number,
): void {
  const font = ctx.font;
  for (const { text, style } of spans) {
    ctx.font = font.replace(/\d+(?:\.\d+)?px/, `${getEffectiveFontSize(style)}px`);
    drawScaledOrSpacedText(ctx, getRunDisplayText(text, style), x, y, scale, spacing, style);
    x += estimateTextWidth(text, style);
  }
  ctx.font = font;
}

function drawRunBox(
  ctx: CanvasRenderingContext2D,
  run: LayoutLine["runs"][number],
  rx: number,
  ry: number,
  effSize: number,
): void {
  const { style } = run;
  const top = ry - effSize * 0.88;
  const height = effSize * 1.18;
  const bgFill = style.highlight ?? style.shading;
  if (bgFill) {
    ctx.fillStyle = bgFill;
    ctx.fillRect(rx, top, run.width, height);
  }
  if (!style.highlight && style.shadingPattern) {
    const pattern = docxShadingFill(ctx, style.shadingPattern);
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(rx, top, run.width, height);
    }
  }
  if (style.textBorder) {
    strokeDocxRunBorder(ctx, style.textBorder, rx, top, run.width, height);
  }
}

function drawGlow(
  ctx: CanvasRenderingContext2D,
  glow: NonNullable<LayoutLine["runs"][number]["style"]["glow"]>,
  draw: (x: number, y: number) => void,
): void {
  if (glow.radiusPt <= 0) return;
  const { a, b, c, d } = ctx.getTransform();
  const scale = Math.max(Math.hypot(a, b), Math.hypot(c, d));
  ctx.save();
  ctx.shadowColor = glow.color;
  // Canvas shadow blur is in device coordinates, unlike the text position.
  ctx.shadowBlur = Math.min(128, glow.radiusPt * scale);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
  draw(0, 0);
  ctx.restore();
}

function runInkPainter(
  ctx: CanvasRenderingContext2D,
  run: LayoutLine["runs"][number],
  display: string,
  effSize: number,
): (x: number, y: number) => void {
  const { style } = run;
  if (isAtomicDocxRun(style)) {
    return (x, y) => paintEastAsianBox(ctx, display, x, y, run.width, effSize, style);
  }
  const scale = style.charScalePct && style.charScalePct > 0 ? style.charScalePct / 100 : 1;
  const spacing = style.charSpacingPt ?? 0;
  if (style.ruby && style.smallCaps) {
    const spans = smallCapsSpans(run.text, style);
    if (style.directionOverride?.direction === "rtl") spans.reverse();
    return (x, y) => drawRubyBaseSpans(ctx, spans, x, y, scale, spacing);
  }
  return (x, y) => drawScaledOrSpacedText(ctx, display, x, y, scale, spacing, style);
}

/** Draws run text supporting `charScalePct`, `charSpacingPt`, `outline`, `textBorder`, and `emphasisMark` (#1583, #1708). */
export function drawRunTextAndMarks(
  ctx: CanvasRenderingContext2D,
  run: LayoutLine["runs"][number],
  rx: number,
  ry: number,
  effSize: number,
  isLink: boolean,
): void {
  const { style } = run;
  if (run.heavyTabLeader) {
    ctx.fillStyle = style.color;
    ctx.fillRect(rx, ry + effSize * 0.1, run.width, Math.max(1.25, effSize * 0.16));
    return;
  }
  const display = getRunDisplayText(run.text, style);
  const paint = runInkPainter(ctx, run, display, effSize);
  const fillCol =
    textGradientPaint(ctx, style.textGradient, rx, ry, run.width, effSize) ??
    style.textFillColor ??
    (isLink ? "#2563eb" : style.color);
  drawRunBox(ctx, run, rx, ry, effSize);
  ctx.fillStyle = fillCol;
  ctx.strokeStyle = fillCol;
  ctx.lineWidth = Math.max(0.6, effSize / 20);
  const draw = (dx: number, dy: number) => paint(rx + dx, ry + dy);
  if (style.shadow || style.emboss || style.imprint) {
    ctx.save();
    const d = Math.max(0.6, effSize / 18) * (style.imprint ? -1 : 1);
    ctx.fillStyle = ctx.strokeStyle = "rgba(0,0,0,0.45)";
    draw(d, d);
    if (style.emboss || style.imprint) {
      ctx.fillStyle = ctx.strokeStyle = "rgba(255,255,255,0.9)";
      draw(-d, -d);
    }
    ctx.restore();
    if (style.emboss || style.imprint)
      ctx.fillStyle = ctx.strokeStyle = style.highlight ?? style.shading ?? "#e5e7eb";
  }
  if (style.glow) drawGlow(ctx, style.glow, draw);
  draw(0, 0);
  drawEmphasisMarks(ctx, display, rx, ry, effSize, style);
}
