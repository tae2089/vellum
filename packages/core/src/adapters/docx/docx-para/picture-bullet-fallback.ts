import type { LayoutImage } from "../docx-layout-types.js";

/** A missing list mark is a dot, not a missing-picture badge. The original gutter stays reserved. */
export function drawPictureBulletFallback(ctx: CanvasRenderingContext2D, image: LayoutImage): void {
  const style = image.pictureBulletFallback;
  if (!style) return;
  ctx.save();
  ctx.fillStyle = style.color;
  ctx.font = `${style.fontSize}px sans-serif`;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillText("•", image.x, image.y + image.height);
  ctx.restore();
}
