import { isSafeExternalUrl } from "../url-policy.js";
import { getXmlAttr, matchTagBlocks } from "./docx/docx-xml.js";
import { drawImageWithSrcRect } from "./pptx/pptx-geometry.js";
import {
  type PptxTransformMeta,
  parseSrcRect,
  parseTransformMeta,
} from "./pptx/pptx-style-refs.js";
import { normalizeArgb } from "./xlsx/xlsx-colors.js";

export interface PictureStyle extends PptxTransformMeta {
  crop?: ReturnType<typeof parseSrcRect>;
  gray?: boolean;
  opacity?: number;
  border?: { color: string; width: number };
  href?: string;
}
export type PictureBounds = { x: number; y: number; width: number; height: number };

export function parsePictureStyle(
  xml: string,
  rels?: Map<string, string>,
  emuPerUnit = 9525,
): PictureStyle {
  const props = matchTagBlocks(xml, "spPr")[0]?.body ?? "";
  const line = matchTagBlocks(props, "a:ln")[0];
  const colorTag = line && matchTagBlocks(line.body, "a:srgbClr")[0];
  const color = colorTag && normalizeArgb(getXmlAttr(colorTag.header, "val"));
  const width = line ? Number.parseFloat(getXmlAttr(line.header, "w") ?? "9525") / emuPerUnit : 1;
  const click = matchTagBlocks(xml, "a:hlinkClick")[0];
  const id = click && getXmlAttr(click.header, "r:id");
  const href = id && rels?.get(id);
  return {
    ...parseTransformMeta(props),
    crop: parseSrcRect(xml),
    ...parseOpacity(xml),
    gray: matchTagBlocks(xml, "a:grayscl").length > 0,
    ...(line && !line.body.includes("<a:noFill")
      ? {
          border: {
            color: color ?? "#000000",
            width: Number.isFinite(width) && width > 0 ? width : 1,
          },
        }
      : {}),
    ...(href && isSafeExternalUrl(href) ? { href } : {}),
  };
}

export function pictureLinkBounds(bounds: PictureBounds, rot = 0): PictureBounds {
  const a = (rot * Math.PI) / 180;
  const c = Math.abs(Math.cos(a)),
    s = Math.abs(Math.sin(a));
  const width = bounds.width * c + bounds.height * s;
  const height = bounds.width * s + bounds.height * c;
  return {
    x: bounds.x + (bounds.width - width) / 2,
    y: bounds.y + (bounds.height - height) / 2,
    width,
    height,
  };
}

function paintGray(
  ctx: CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  b: PictureBounds,
  style: PictureStyle,
) {
  if (typeof ctx.filter === "string") {
    ctx.save();
    ctx.filter = "grayscale(100%)";
    drawImageWithSrcRect(ctx, bitmap, b.x, b.y, b.width, b.height, style.crop);
    ctx.restore();
    return;
  }
  // WebKit without canvas filters: bound temporary pixels independently of the source dimensions.
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.min(2048, bitmap.width));
  canvas.height = Math.max(1, Math.min(2048, bitmap.height));
  const scratch = canvas.getContext("2d");
  if (!scratch) return;
  drawImageWithSrcRect(scratch, bitmap, 0, 0, canvas.width, canvas.height, style.crop);
  const pixels = scratch.getImageData(0, 0, canvas.width, canvas.height);
  const d = pixels.data;
  for (let i = 0; i < d.length; i += 4) {
    const gray = d[i] * 0.2126 + d[i + 1] * 0.7152 + d[i + 2] * 0.0722;
    d[i] = gray;
    d[i + 1] = gray;
    d[i + 2] = gray;
  }
  scratch.putImageData(pixels, 0, 0);
  ctx.drawImage(canvas, b.x, b.y, b.width, b.height);
}

export function paintPicture(
  ctx: CanvasRenderingContext2D,
  bitmap: ImageBitmap,
  b: PictureBounds,
  style?: PictureStyle,
) {
  if (
    !style ||
    !(
      style.rot ||
      style.flipH ||
      style.flipV ||
      style.gray ||
      style.opacity !== undefined ||
      style.border
    )
  ) {
    drawImageWithSrcRect(ctx, bitmap, b.x, b.y, b.width, b.height, style?.crop);
    return;
  }
  ctx.save();
  try {
    const x = b.x + b.width / 2,
      y = b.y + b.height / 2;
    ctx.translate(x, y);
    if (style.rot) ctx.rotate((style.rot * Math.PI) / 180);
    if (style.flipH || style.flipV) ctx.scale(style.flipH ? -1 : 1, style.flipV ? -1 : 1);
    ctx.translate(-x, -y);
    const previousAlpha = ctx.globalAlpha;
    if (style.opacity !== undefined) ctx.globalAlpha *= style.opacity;
    if (style.gray) paintGray(ctx, bitmap, b, style);
    else drawImageWithSrcRect(ctx, bitmap, b.x, b.y, b.width, b.height, style.crop);
    ctx.globalAlpha = previousAlpha;
    if (style.border) {
      ctx.strokeStyle = style.border.color;
      ctx.lineWidth = style.border.width;
      ctx.strokeRect(b.x, b.y, b.width, b.height);
    }
  } finally {
    ctx.restore();
  }
}

function parseOpacity(xml: string) {
  const alpha = matchTagBlocks(xml, "a:alphaModFix")[0];
  const opacity = alpha
    ? Number.parseFloat(getXmlAttr(alpha.header, "amt") ?? "100000") / 100000
    : 1;
  return Number.isFinite(opacity) && opacity < 1 ? { opacity: Math.max(0, opacity) } : {};
}
