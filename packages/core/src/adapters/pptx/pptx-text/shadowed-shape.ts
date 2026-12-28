import { traceCustomPath } from "../pptx-custom-geom.js";
import { drawPresetShapePath, withPptxShapeShadow } from "../pptx-geometry.js";
import type { PptxTextBox } from "../pptx-types.js";

/** How far aside, in points, a shape is painted so that only its shadow reaches the slide. */
const ASIDE = 1e4;

/**
 * A filled shape casts one shadow from behind it. The shadow is painted first, without the shape
 * and only outside its fill; the shape is then painted once, so a translucent line stays even.
 */
export function paintShadowedShape(
  ctx: CanvasRenderingContext2D,
  box: PptxTextBox,
  draw: () => void,
): void {
  const filled = Boolean(
    box.fillColor ||
      box.fillGradient ||
      box.fillPattern ||
      box.fillImagePath ||
      box.useSlideBackground,
  );
  if (!box.shadow || !filled || typeof ctx.clip !== "function") {
    withPptxShapeShadow(ctx, box, draw);
    return;
  }
  ctx.save();
  clipOutsideOutline(ctx, box);
  withPptxShapeShadow(ctx, box, () => paintShadowOnly(ctx, draw));
  ctx.restore();
  draw();
}

function paintShadowOnly(ctx: CanvasRenderingContext2D, draw: () => void): void {
  // Shadow offsets are in device pixels, so the step aside is undone through the transform.
  const { a, b } = ctx.getTransform?.() ?? { a: 1, b: 0 };
  ctx.shadowOffsetX += a * ASIDE;
  ctx.shadowOffsetY += b * ASIDE;
  ctx.translate(-ASIDE, 0);
  draw();
  ctx.translate(ASIDE, 0);
}

/** Clips to the outside of every filled path, one by one, so that overlaps stay outside too. */
function clipOutsideOutline(ctx: CanvasRenderingContext2D, box: PptxTextBox): void {
  // The outline helpers start a path of their own; here they have to add to the surrounding one.
  const outline = new Proxy(ctx, {
    get: (target, key) => {
      if (key === "beginPath") return () => {};
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set: (target, key, value) => Reflect.set(target, key, value),
  });
  const clipOutside = (trace: () => void) => {
    ctx.beginPath();
    ctx.rect(-1e5, -1e5, 2e5, 2e5);
    trace();
    ctx.clip("evenodd");
  };
  if (!box.customGeom) {
    clipOutside(() => drawPresetShapePath(outline, box));
    return;
  }
  for (const path of box.customGeom.paths) {
    if (path.fill === "none") continue;
    clipOutside(() => traceCustomPath(outline, path, box.x, box.y, box.width, box.height));
  }
}
