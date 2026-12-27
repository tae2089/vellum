import { graphemes } from "../../graphemes.js";
import type { LayoutLine, LayoutParagraphBox } from "./docx-layout.js";
import { getEffectiveFontSize, getRunDisplayText } from "./docx-metrics.js";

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

/** Draws paragraph background shading and individual top/bottom/left/right borders (#1582). */
export function drawParagraphBoxes(
  ctx: CanvasRenderingContext2D,
  boxes: readonly LayoutParagraphBox[] | undefined,
): void {
  if (!boxes || boxes.length === 0) return;
  for (const box of boxes) {
    if (box.shading) {
      ctx.fillStyle = box.shading;
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
    const b = box.borders;
    if (!b) continue;
    const edges: Array<[typeof b.top, number, number, number, number]> = [
      [b.top, box.x, box.y, box.x + box.width, box.y],
      [b.bottom, box.x, box.y + box.height, box.x + box.width, box.y + box.height],
      [b.left, box.x, box.y, box.x, box.y + box.height],
      [b.right, box.x + box.width, box.y, box.x + box.width, box.y + box.height],
    ];
    for (const [edge, x1, y1, x2, y2] of edges) {
      if (!edge) continue;
      ctx.strokeStyle = edge.color;
      ctx.lineWidth = edge.sizePt;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
  }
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
  outline: boolean,
): void {
  const draw = (text: string, x: number, y: number) => {
    if (outline) ctx.strokeText(text, x, y);
    else ctx.fillText(text, x, y);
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
    for (const ch of graphemes(display)) {
      draw(ch, localX, 0);
      localX += ctx.measureText(ch).width + spacing / scaleX;
    }
  }
  ctx.restore();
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
  const display = getRunDisplayText(run.text, style);
  const scaleX = style.charScalePct && style.charScalePct > 0 ? style.charScalePct / 100 : 1;
  const spacing = style.charSpacingPt ?? 0;
  const fillCol = isLink ? "#2563eb" : style.color;
  const bgFill = style.highlight ?? style.shading;
  if (bgFill) {
    ctx.fillStyle = bgFill;
    ctx.fillRect(rx, ry - effSize * 0.88, run.width, effSize * 1.18);
  }
  if (style.textBorder) {
    ctx.strokeStyle = style.textBorder.color;
    ctx.lineWidth = style.textBorder.sizePt;
    ctx.strokeRect(rx, ry - effSize * 0.88, run.width, effSize * 1.18);
  }
  ctx.fillStyle = fillCol;
  ctx.strokeStyle = fillCol;
  ctx.lineWidth = Math.max(0.6, effSize / 20);
  const draw = (dx: number, dy: number) =>
    drawScaledOrSpacedText(ctx, display, rx + dx, ry + dy, scaleX, spacing, Boolean(style.outline));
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
    if (style.emboss || style.imprint) ctx.fillStyle = ctx.strokeStyle = bgFill ?? "#e5e7eb";
  }
  draw(0, 0);
  drawEmphasisMarks(ctx, display, rx, ry, effSize, style);
}
