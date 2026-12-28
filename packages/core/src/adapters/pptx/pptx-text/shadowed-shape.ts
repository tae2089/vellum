import { traceCustomPath } from "../pptx-custom-geom.js";
import { drawPresetShapePath, withPptxShapeShadow } from "../pptx-geometry.js";
import type { PptxTextBox } from "../pptx-types.js";

/**
 * A filled shape casts one shadow from behind it. Its fill and outline are painted one by one, so
 * the shadowed pass keeps outside the outline and the shape is then painted again without it.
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
  withPptxShapeShadow(ctx, box, draw);
  ctx.restore();
  draw();
}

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
  ctx.beginPath();
  ctx.rect(-1e5, -1e5, 2e5, 2e5);
  if (box.customGeom) {
    for (const path of box.customGeom.paths) {
      if (path.fill !== "none") traceCustomPath(outline, path, box.x, box.y, box.width, box.height);
    }
  } else {
    drawPresetShapePath(outline, box);
  }
  ctx.clip("evenodd");
}
