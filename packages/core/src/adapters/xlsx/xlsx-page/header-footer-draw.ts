import {
  headerFooterKind,
  headerFooterPair,
  headerFooterPictureKey,
  parseXlsxHeaderCodes,
  type XlsxHeaderFooter,
  type XlsxHeaderPicture,
  type XlsxHeaderSections,
  type XlsxPageNumbering,
} from "./header-footer.js";
import { paintXlsxHeaderPicture } from "./header-picture-effects.js";
import { XLSX_NORMAL_SIDE_MARGIN_INCHES } from "./print-paper-stock.js";

const PX_PER_POINT = 96 / 72;
const PX_PER_INCH = 96;

/** The paper in CSS pixels, and where its side margins are. */
export interface XlsxHeaderPaper {
  width: number;
  height: number;
  left: number;
  right: number;
  /** The content scale, which the header follows when `scaleWithDoc` is on. */
  scale: number;
}

type Segment = XlsxHeaderSections["left"][number][number];

function setFont(ctx: CanvasRenderingContext2D, segment: Segment, size: number, stack: string) {
  const family = segment.family ? `"${segment.family}", ${stack}` : stack;
  const weight = `${segment.italic ? "italic " : ""}${segment.bold ? "700" : "400"}`;
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.fillStyle = segment.color;
}

type PictureBitmaps = ReadonlyMap<string, ImageBitmap | null>;
interface PictureBox {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  style?: XlsxHeaderPicture["style"];
}

function pictureBox(
  picture: XlsxHeaderPicture | undefined,
  bitmaps: PictureBitmaps | undefined,
  scale: number,
): PictureBox | undefined {
  if (!picture) return undefined;
  const bitmap = bitmaps?.get(picture.path);
  if (!bitmap?.width || !bitmap.height) return undefined;
  const crop = picture.style?.crop;
  const naturalWidth = crop ? bitmap.width * (1 - crop.l - crop.r) : bitmap.width;
  const naturalHeight = crop ? bitmap.height * (1 - crop.t - crop.b) : bitmap.height;
  const ratio = naturalWidth / naturalHeight;
  const width = picture.width ?? (picture.height ? picture.height * ratio : naturalWidth);
  const height = picture.height ?? width / ratio;
  return { bitmap, width: width * scale, height: height * scale, style: picture.style };
}

interface HeaderPart {
  segment: Segment;
  size: number;
  width: number;
  picture?: PictureBox;
}
function measureLine(
  ctx: CanvasRenderingContext2D,
  line: Segment[],
  scale: number,
  stack: string,
  picture: PictureBox | undefined,
): HeaderPart[] {
  const parts: HeaderPart[] = [];
  for (const segment of line) {
    const size = segment.size * PX_PER_POINT * scale;
    if (segment.picture) {
      if (picture) parts.push({ segment, size, width: picture.width, picture });
    } else {
      setFont(ctx, segment, size, stack);
      parts.push({ segment, size, width: ctx.measureText(segment.text).width });
    }
  }
  return parts;
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  parts: HeaderPart[],
  anchor: { x: number; top: number; height: number; share: number },
  stack: string,
) {
  const baseline = anchor.top + anchor.height * 0.8;
  let x = anchor.x - parts.reduce((sum, part) => sum + part.width, 0) * anchor.share;
  for (const { segment, size, width, picture } of parts) {
    if (picture) {
      paintXlsxHeaderPicture(
        ctx,
        picture.bitmap,
        {
          x,
          y: anchor.top + (anchor.height - picture.height) / 2,
          width: picture.width,
          height: picture.height,
        },
        picture.style,
      );
      x += width;
      continue;
    }
    setFont(ctx, segment, size, stack);
    ctx.fillText(segment.text, x, baseline);
    const rule = Math.max(1, size / 14);
    if (segment.underline || segment.doubleUnderline) {
      const underlineY = baseline + size * 0.12;
      ctx.fillRect(x, underlineY, width, rule);
      if (segment.doubleUnderline) ctx.fillRect(x, underlineY + 2 * rule, width, rule);
    }
    if (segment.strike) ctx.fillRect(x, baseline - size * 0.28, width, rule);
    x += width;
  }
}

const lineHeight = (line: HeaderPart[], scale: number) =>
  Math.max(
    11 * PX_PER_POINT * scale * 1.2,
    ...line.map((part) => part.picture?.height ?? part.size * 1.2),
  );

/** A header grows down from its margin, a footer up from its own. */
function drawBlock(
  ctx: CanvasRenderingContext2D,
  sections: XlsxHeaderSections,
  paper: XlsxHeaderPaper,
  edge: { from: "top" | "bottom"; at: number },
  scale: number,
  stack: string,
  pictureAt: (place: keyof XlsxHeaderSections) => PictureBox | undefined,
) {
  const places = [
    ["left", paper.left, 0],
    ["center", (paper.left + paper.right) / 2, 0.5],
    ["right", paper.right, 1],
  ] as const;
  for (const [name, x, share] of places) {
    const picture = pictureAt(name);
    const lines = sections[name].map((line) => {
      const parts = measureLine(ctx, line, scale, stack, picture);
      return { parts, height: lineHeight(parts, scale) };
    });
    const total = lines.reduce((sum, line) => sum + line.height, 0);
    let top = edge.from === "top" ? edge.at : edge.at - total;
    for (const { parts, height } of lines) {
      drawLine(ctx, parts, { x, top, height, share }, stack);
      top += height;
    }
  }
}

/** Draws the saved header and footer of one printed page onto the paper (#3399). */
export function drawXlsxHeaderFooter(
  ctx: CanvasRenderingContext2D,
  saved: XlsxHeaderFooter,
  numbering: XlsxPageNumbering,
  paper: XlsxHeaderPaper,
  fontStack: string,
  bitmaps?: PictureBitmaps,
): void {
  const pair = headerFooterPair(saved, numbering);
  const kind = headerFooterKind(saved, numbering);
  const scale = saved.scaleWithDoc ? paper.scale : 1;
  const inset = XLSX_NORMAL_SIDE_MARGIN_INCHES * PX_PER_INCH;
  const headerPaper =
    saved.alignWithMargins === false
      ? { ...paper, left: inset, right: paper.width - inset }
      : paper;
  const now = new Date();
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  if (pair.header) {
    const at = saved.headerMargin * PX_PER_INCH;
    const sections = parseXlsxHeaderCodes(pair.header, numbering, now, saved.themeSlots);
    drawBlock(ctx, sections, headerPaper, { from: "top", at }, scale, fontStack, (place) =>
      pictureBox(
        saved.pictures?.get(headerFooterPictureKey(place, "header", kind)),
        bitmaps,
        scale,
      ),
    );
  }
  if (pair.footer) {
    const at = paper.height - saved.footerMargin * PX_PER_INCH;
    const sections = parseXlsxHeaderCodes(pair.footer, numbering, now, saved.themeSlots);
    drawBlock(ctx, sections, headerPaper, { from: "bottom", at }, scale, fontStack, (place) =>
      pictureBox(
        saved.pictures?.get(headerFooterPictureKey(place, "footer", kind)),
        bitmaps,
        scale,
      ),
    );
  }
  ctx.restore();
}
