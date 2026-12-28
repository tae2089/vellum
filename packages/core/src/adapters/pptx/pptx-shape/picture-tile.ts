import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { type OfficeRasterImage, officeBitmapPointsPerPixel } from "../../office-image-cache.js";
import { parseDrawingPercent } from "./drawing-percent.js";

const anchors = {
  tl: [0, 0],
  t: [0.5, 0],
  tr: [1, 0],
  l: [0, 0.5],
  ctr: [0.5, 0.5],
  r: [1, 0.5],
  bl: [0, 1],
  b: [0.5, 1],
  br: [1, 1],
} as const;

type Alignment = keyof typeof anchors;
export interface PictureTile {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  alignment: Alignment;
  flip?: "x" | "y" | "xy";
}
interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

function alignmentOf(value: string | null): Alignment {
  return value && Object.hasOwn(anchors, value) ? (value as Alignment) : "tl";
}

export function parseBlipFillTile(xml: string): PictureTile | undefined {
  const fill = matchTagBlocks(xml, "a:blipFill")[0];
  const tile = matchTagBlocks(fill?.body ?? "", "a:tile")[0];
  if (!tile) return;
  const scale = (key: string) => {
    const value = parseDrawingPercent(getXmlAttr(tile.header, key)) ?? 1;
    return value > 0 ? value : 1;
  };
  const offset = (key: string) => {
    const value = Number(getXmlAttr(tile.header, key));
    return Number.isFinite(value) ? value / 12700 : 0;
  };
  const flip = getXmlAttr(tile.header, "flip");
  return {
    scaleX: scale("sx"),
    scaleY: scale("sy"),
    offsetX: offset("tx"),
    offsetY: offset("ty"),
    alignment: alignmentOf(getXmlAttr(tile.header, "algn")),
    ...(flip === "x" || flip === "y" || flip === "xy" ? { flip } : {}),
  };
}

function tileSource(bmp: OfficeRasterImage, tile: PictureTile) {
  if (!tile.flip) return { source: bmp, width: bmp.width, height: bmp.height };
  if (typeof OffscreenCanvas === "undefined" && typeof document === "undefined") return;
  const nx = tile.flip.includes("x") ? 2 : 1;
  const ny = tile.flip.includes("y") ? 2 : 1;
  const shrink = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
  const width = Math.max(1, Math.round(bmp.width * shrink));
  const height = Math.max(1, Math.round(bmp.height * shrink));
  const source =
    typeof OffscreenCanvas === "undefined"
      ? document.createElement("canvas")
      : new OffscreenCanvas(1, 1);
  source.width = nx * width;
  source.height = ny * height;
  const ctx = source.getContext("2d") as CanvasRenderingContext2D | null;
  if (!ctx) return;
  for (let y = 0; y < ny; y++) {
    for (let x = 0; x < nx; x++) {
      ctx.setTransform(x ? -1 : 1, 0, 0, y ? -1 : 1, x * 2 * width, y * 2 * height);
      ctx.drawImage(bmp, 0, 0, width, height);
    }
  }
  return { source, width, height };
}

export function paintImageTile(
  ctx: CanvasRenderingContext2D,
  bmp: OfficeRasterImage,
  frame: Frame,
  tile?: PictureTile,
): boolean {
  if (!tile || !bmp.width || !bmp.height || typeof ctx.createPattern !== "function") return false;
  const source = tileSource(bmp, tile);
  if (!source) return false;
  const pattern = ctx.createPattern(source.source, "repeat");
  if (!pattern || typeof pattern.setTransform !== "function") return false;
  const resolution = officeBitmapPointsPerPixel(bmp);
  const width = bmp.width * resolution.x * tile.scaleX;
  const height = bmp.height * resolution.y * tile.scaleY;
  const [ax, ay] = anchors[tile.alignment];
  pattern.setTransform({
    a: width / source.width,
    d: height / source.height,
    e: frame.x + (frame.width - width) * ax + tile.offsetX,
    f: frame.y + (frame.height - height) * ay + tile.offsetY,
  });
  ctx.save();
  ctx.fillStyle = pattern;
  ctx.fillRect(frame.x, frame.y, frame.width, frame.height);
  ctx.restore();
  return true;
}

export function paintTiledPicture(
  ctx: CanvasRenderingContext2D,
  bitmap: OfficeRasterImage,
  box: Frame & { fillImageTile?: PictureTile },
): boolean {
  return paintImageTile(ctx, bitmap, box, box.fillImageTile);
}
