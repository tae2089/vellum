import { extendedShape } from "./pptx-extra-presets.js";
import { gradientPattern } from "./pptx-gradient-path.js";
import type {
  PptxDashStyle,
  PptxGradientFill,
  PptxImage,
  PptxParsedPresentation,
  PptxSlide,
  PptxTextBox,
} from "./pptx-types.js";

function polyPath(
  ctx: CanvasRenderingContext2D,
  pts: readonly (readonly [number, number])[],
): void {
  const first = pts[0];
  if (!first) return;
  ctx.moveTo(first[0], first[1]);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p) ctx.lineTo(p[0], p[1]);
  }
  ctx.closePath();
}

function drawArrowPreset(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  kind: "rightArrow" | "leftArrow" | "upArrow" | "downArrow",
  adj?: PptxTextBox["adjustments"],
): void {
  const inset = (1 - Math.min(1, adj?.adj1 ?? 0.5)) / 2;
  const headSize = (length: number, thickness: number) =>
    adj?.adj2 === undefined
      ? Math.min(length * 0.4, thickness * 0.65)
      : Math.min(length, Math.min(length, thickness) * adj.adj2);
  if (kind === "rightArrow") {
    const head = headSize(w, h);
    const hy = h * inset;
    polyPath(ctx, [
      [x, y + hy],
      [x + w - head, y + hy],
      [x + w - head, y],
      [x + w, y + h / 2],
      [x + w - head, y + h],
      [x + w - head, y + h - hy],
      [x, y + h - hy],
    ]);
  } else if (kind === "leftArrow") {
    const head = headSize(w, h);
    const hy = h * inset;
    polyPath(ctx, [
      [x, y + h / 2],
      [x + head, y],
      [x + head, y + hy],
      [x + w, y + hy],
      [x + w, y + h - hy],
      [x + head, y + h - hy],
      [x + head, y + h],
    ]);
  } else if (kind === "upArrow") {
    const head = headSize(h, w);
    const hx = w * inset;
    polyPath(ctx, [
      [x + w / 2, y],
      [x + w, y + head],
      [x + w - hx, y + head],
      [x + w - hx, y + h],
      [x + hx, y + h],
      [x + hx, y + head],
      [x, y + head],
    ]);
  } else {
    const head = headSize(h, w);
    const hx = w * inset;
    polyPath(ctx, [
      [x + hx, y],
      [x + w - hx, y],
      [x + w - hx, y + h - head],
      [x + w, y + h - head],
      [x + w / 2, y + h],
      [x, y + h - head],
      [x + hx, y + h - head],
    ]);
  }
}

function drawPolygonPreset(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  shapeType: string,
): boolean {
  if (shapeType === "diamond") {
    polyPath(ctx, [
      [x + w / 2, y],
      [x + w, y + h / 2],
      [x + w / 2, y + h],
      [x, y + h / 2],
    ]);
    return true;
  }
  if (shapeType === "parallelogram") {
    const s = Math.min(w * 0.25, h * 0.5);
    polyPath(ctx, [
      [x + s, y],
      [x + w, y],
      [x + w - s, y + h],
      [x, y + h],
    ]);
    return true;
  }
  if (shapeType === "trapezoid") {
    const s = Math.min(w * 0.2, h * 0.5);
    polyPath(ctx, [
      [x + s, y],
      [x + w - s, y],
      [x + w, y + h],
      [x, y + h],
    ]);
    return true;
  }
  if (shapeType === "hexagon") {
    const s = Math.min(w * 0.25, h * 0.5);
    polyPath(ctx, [
      [x + s, y],
      [x + w - s, y],
      [x + w, y + h / 2],
      [x + w - s, y + h],
      [x + s, y + h],
      [x, y + h / 2],
    ]);
    return true;
  }
  if (shapeType === "homePlate") {
    const s = Math.min(w * 0.3, h * 0.5);
    polyPath(ctx, [
      [x, y],
      [x + w - s, y],
      [x + w, y + h / 2],
      [x + w - s, y + h],
      [x, y + h],
    ]);
    return true;
  }
  if (shapeType === "chevron") {
    const s = Math.min(w * 0.3, h * 0.5);
    polyPath(ctx, [
      [x, y],
      [x + w - s, y],
      [x + w, y + h / 2],
      [x + w - s, y + h],
      [x, y + h],
      [x + s, y + h / 2],
    ]);
    return true;
  }
  if (shapeType === "rtTriangle") {
    polyPath(ctx, [
      [x, y],
      [x + w, y + h],
      [x, y + h],
    ]);
    return true;
  }
  if (shapeType === "triangle") {
    polyPath(ctx, [
      [x + w / 2, y],
      [x + w, y + h],
      [x, y + h],
    ]);
    return true;
  }
  return false;
}

function drawCalloutOrStarPreset(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  shapeType: string,
): boolean {
  if (shapeType === "wedgeRectCallout" || shapeType === "wedgeRoundRectCallout") {
    const bh = h * 0.78;
    polyPath(ctx, [
      [x, y],
      [x + w, y],
      [x + w, y + bh],
      [x + w * 0.45, y + bh],
      [x + w * 0.25, y + h],
      [x + w * 0.28, y + bh],
      [x, y + bh],
    ]);
    return true;
  }
  if (shapeType === "star5") {
    const cx = x + w / 2;
    const cy = y + h / 2;
    const pts: [number, number][] = [];
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const rScale = i % 2 === 0 ? 0.5 : 0.2;
      pts.push([cx + Math.cos(ang) * w * rScale, cy + Math.sin(ang) * h * rScale]);
    }
    polyPath(ctx, pts);
    return true;
  }
  if (shapeType === "plus") {
    const tx = w * 0.3;
    const ty = h * 0.3;
    polyPath(ctx, [
      [x + tx, y],
      [x + w - tx, y],
      [x + w - tx, y + ty],
      [x + w, y + ty],
      [x + w, y + h - ty],
      [x + w - tx, y + h - ty],
      [x + w - tx, y + h],
      [x + tx, y + h],
      [x + tx, y + h - ty],
      [x, y + h - ty],
      [x, y + ty],
      [x + tx, y + ty],
    ]);
    return true;
  }
  return false;
}

/** Draws common DrawingML preset geometry paths onto `ctx` (#1572). */
export function drawPresetShapePath(ctx: CanvasRenderingContext2D, box: PptxTextBox): void {
  const { x, y, width: w, height: h, shapeType = "rect" } = box;
  ctx.beginPath();
  if (shapeType === "ellipse") {
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (shapeType === "roundRect" && typeof ctx.roundRect === "function") {
    const adj = box.adjustments?.adj;
    ctx.roundRect(
      x,
      y,
      w,
      h,
      adj === undefined ? Math.min(8, w / 6, h / 6) : Math.min(w, h) * Math.min(0.5, adj),
    );
  } else if (
    shapeType === "rightArrow" ||
    shapeType === "leftArrow" ||
    shapeType === "upArrow" ||
    shapeType === "downArrow"
  ) {
    drawArrowPreset(ctx, x, y, w, h, shapeType, box.adjustments);
  } else if (
    !drawPolygonPreset(ctx, x, y, w, h, shapeType) &&
    !drawCalloutOrStarPreset(ctx, x, y, w, h, shapeType) &&
    !extendedShape(ctx, shapeType, x, y, w, h)
  ) {
    ctx.rect(x, y, w, h);
  }
}

const DASH_PATTERN_MAP = new Map<string, readonly number[]>([
  ["dot", [1.5, 2.5]],
  ["sysDot", [1.2, 2.2]],
  ["dash", [5, 3]],
  ["sysDash", [4, 2.5]],
  ["lgDash", [9, 4]],
  ["dashDot", [5, 2.5, 1.5, 2.5]],
  ["lgDashDot", [9, 3, 1.5, 3]],
  ["lgDashDotDot", [9, 3, 1.5, 3, 1.5, 3]],
  ["sysDashDot", [4, 2, 1.2, 2]],
  ["sysDashDotDot", [4, 2, 1.2, 2, 1.2, 2]],
]);

/** Applies preset and custom DrawingML dash patterns to the canvas. */
export function applyLineDash(
  ctx: CanvasRenderingContext2D,
  dashStyle: PptxDashStyle | undefined,
  strokeWidth: number,
): void {
  if (typeof ctx.setLineDash !== "function" || !dashStyle || dashStyle === "solid") return;
  const preset = typeof dashStyle === "string";
  const pattern = preset ? DASH_PATTERN_MAP.get(dashStyle) : dashStyle;
  if (!pattern) return;
  const scale = preset ? Math.max(1, strokeWidth) : strokeWidth;
  ctx.setLineDash(pattern.map((v) => v * scale));
}

/** Creates a Canvas linear gradient fill (falling back to the first stop color in mocks) (#1456). */
export function resolveLinearGradientFill(
  ctx: CanvasRenderingContext2D,
  grad: PptxGradientFill,
  x: number,
  y: number,
  w: number,
  h: number,
): string | CanvasGradient | CanvasPattern {
  const first = grad.stops[0]?.color ?? "#cbd5e1";
  if (typeof ctx.createLinearGradient !== "function" || grad.stops.length < 2) return first;
  if (grad.path || grad.tileRect) return gradientPattern(ctx, grad, x, y, w, h) ?? first;
  const rad = (grad.angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = Math.sin(rad);
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const canvasGrad = ctx.createLinearGradient(
    cx - dx * half,
    cy - dy * half,
    cx + dx * half,
    cy + dy * half,
  );
  for (const s of grad.stops) {
    canvasGrad.addColorStop(Math.max(0, Math.min(1, s.pos)), s.color);
  }
  return canvasGrad;
}

/** Draws an image honoring large (`>50%`) and negative `<a:srcRect>` crop/inset values (#1475). */
export function drawImageWithSrcRect(
  ctx: CanvasRenderingContext2D,
  bmp: ImageBitmap | HTMLCanvasElement | OffscreenCanvas,
  x: number,
  y: number,
  width: number,
  height: number,
  crop: PptxImage["srcRect"],
): void {
  if (!crop) {
    ctx.drawImage(bmp, x, y, width, height);
    return;
  }
  const spanW = 1 - crop.l - crop.r;
  const spanH = 1 - crop.t - crop.b;
  if (!(spanW > 1e-4 && spanH > 1e-4)) return;
  const sx = crop.l >= 0 ? bmp.width * crop.l : 0;
  const sy = crop.t >= 0 ? bmp.height * crop.t : 0;
  const ex = crop.r >= 0 ? bmp.width * (1 - crop.r) : bmp.width;
  const ey = crop.b >= 0 ? bmp.height * (1 - crop.b) : bmp.height;
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);
  const dx = x + (crop.l < 0 ? (-crop.l / spanW) * width : 0);
  const dy = y + (crop.t < 0 ? (-crop.t / spanH) * height : 0);
  const dw = Math.max(1, ((ex - sx) / bmp.width / spanW) * width);
  const dh = Math.max(1, ((ey - sy) / bmp.height / spanH) * height);
  ctx.drawImage(bmp, sx, sy, sw, sh, dx, dy, dw, dh);
}

export function collectSlideMediaPaths(slide: PptxSlide): string[] {
  const paths = new Set<string>(slide.images.map((img) => img.mediaPath));
  for (const table of slide.tables) {
    for (const cell of table.cells?.flat() ?? []) {
      if (cell.fillImagePath) paths.add(cell.fillImagePath);
    }
  }
  if (slide.backgroundImagePath) paths.add(slide.backgroundImagePath);
  for (const box of slide.textBoxes) {
    if (box.fillImagePath) paths.add(box.fillImagePath);
    for (const para of box.paragraphs) {
      if (para.bulletImagePath) paths.add(para.bulletImagePath);
    }
  }
  return [...paths];
}

export function drawSlideBackground(
  ctx: CanvasRenderingContext2D,
  slide: PptxSlide,
  pres: PptxParsedPresentation,
  bitmapByPath: Map<string, ImageBitmap | null>,
): void {
  const bgBmp = slide.backgroundImagePath ? bitmapByPath.get(slide.backgroundImagePath) : undefined;
  if (bgBmp) ctx.drawImage(bgBmp, 0, 0, pres.slideWidthPt, pres.slideHeightPt);
  else if (slide.backgroundGradient) {
    ctx.fillStyle = resolveLinearGradientFill(
      ctx,
      slide.backgroundGradient,
      0,
      0,
      pres.slideWidthPt,
      pres.slideHeightPt,
    );
    ctx.fillRect(0, 0, pres.slideWidthPt, pres.slideHeightPt);
  }
}
