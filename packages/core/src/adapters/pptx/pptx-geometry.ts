import { extendedShape } from "./pptx-extra-presets.js";
import { resolveLinearGradientFill } from "./pptx-gradient-path.js";
import { pictureBackgroundStyle } from "./pptx-shape/picture-paint.js";
import { paintImageTile } from "./pptx-shape/picture-tile.js";

export { resolveLinearGradientFill };

import type {
  PptxDashStyle,
  PptxImage,
  PptxParsedPresentation,
  PptxSlide,
  PptxTextBox,
  SlideBackgroundFill,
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

export { applyPptxPathFill } from "./pptx-custom-geom.js";
export { drawImageWithSrcRect } from "./pptx-shape/picture-paint.js";
export { paintTiledPicture } from "./pptx-shape/picture-tile.js";
export { tonePptxPictureBitmap } from "./pptx-shape/picture-tone.js";
export { withPptxShapeShadow } from "./pptx-shape/shape-shadow.js";
export { withPptxStrokeGeometry } from "./pptx-shape/stroke-geometry.js";

/** Paint the picture shape's own fill independently of the image alpha or crop. */
export function paintPictureBackground(ctx: CanvasRenderingContext2D, image: PptxImage): void {
  const background = pictureBackgroundStyle(ctx, image);
  if (!background) return;
  ctx.save();
  drawPresetShapePath(ctx, { ...image, paragraphs: [] });
  ctx.fillStyle = background;
  ctx.fill();
  ctx.restore();
}

export function collectSlideMediaPaths(slide: PptxSlide): string[] {
  const paths = new Set<string>(slide.images.map((img) => img.mediaPath));
  for (const table of slide.tables) {
    if (table.backgroundImage) paths.add(table.backgroundImage.path);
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

function paintBackgroundOverlay(
  ctx: CanvasRenderingContext2D,
  { width, height, gradient, imagePath, imageTile }: Omit<SlideBackgroundFill, "color">,
  bitmaps: Map<string, ImageBitmap | null>,
): void {
  const bitmap = imagePath ? bitmaps.get(imagePath) : undefined;
  if (bitmap) {
    if (!paintImageTile(ctx, bitmap, { x: 0, y: 0, width, height }, imageTile)) {
      ctx.drawImage(bitmap, 0, 0, width, height);
    }
  } else if (gradient) {
    ctx.fillStyle = resolveLinearGradientFill(ctx, gradient, 0, 0, width, height);
    ctx.fillRect(0, 0, width, height);
  }
}

export function drawSlideBackground(
  ctx: CanvasRenderingContext2D,
  slide: PptxSlide,
  pres: PptxParsedPresentation,
  bitmapByPath: Map<string, ImageBitmap | null>,
): void {
  paintBackgroundOverlay(
    ctx,
    {
      width: pres.slideWidthPt,
      height: pres.slideHeightPt,
      gradient: slide.backgroundGradient,
      imagePath: slide.backgroundImagePath,
      imageTile: slide.backgroundImageTile,
    },
    bitmapByPath,
  );
}

/** Shape path already clipped by the caller; sample the slide in its own coordinates. */
export function paintPptxSlideBackgroundFill(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  bitmaps: Map<string, ImageBitmap | null>,
): void {
  const bg = box.useSlideBackground;
  if (!bg) return;
  if (box.rot || box.flipH || box.flipV) {
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    ctx.translate(cx, cy);
    ctx.scale(box.flipH ? -1 : 1, box.flipV ? -1 : 1);
    if (box.rot) ctx.rotate((-box.rot * Math.PI) / 180);
    ctx.translate(-cx, -cy);
  }
  ctx.fillStyle = bg.color;
  ctx.fillRect(0, 0, bg.width, bg.height);
  paintBackgroundOverlay(ctx, bg, bitmaps);
}
