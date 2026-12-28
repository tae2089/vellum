import {
  headerFooterPair,
  parseXlsxHeaderCodes,
  type XlsxHeaderFooter,
  type XlsxHeaderSections,
  type XlsxPageNumbering,
} from "./header-footer.js";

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

function drawLine(
  ctx: CanvasRenderingContext2D,
  line: Segment[],
  anchor: { x: number; baseline: number; share: number },
  scale: number,
  stack: string,
) {
  const sized = line.map((segment) => {
    const size = segment.size * PX_PER_POINT * scale;
    setFont(ctx, segment, size, stack);
    return { segment, size, width: ctx.measureText(segment.text).width };
  });
  let x = anchor.x - sized.reduce((sum, part) => sum + part.width, 0) * anchor.share;
  for (const { segment, size, width } of sized) {
    setFont(ctx, segment, size, stack);
    ctx.fillText(segment.text, x, anchor.baseline);
    const rule = Math.max(1, size / 14);
    if (segment.underline) ctx.fillRect(x, anchor.baseline + size * 0.12, width, rule);
    if (segment.strike) ctx.fillRect(x, anchor.baseline - size * 0.28, width, rule);
    x += width;
  }
}

const lineHeight = (line: Segment[], scale: number) =>
  Math.max(11, ...line.map((segment) => segment.size)) * PX_PER_POINT * scale * 1.2;

/** A header grows down from its margin, a footer up from its own. */
function drawBlock(
  ctx: CanvasRenderingContext2D,
  sections: XlsxHeaderSections,
  paper: XlsxHeaderPaper,
  edge: { from: "top" | "bottom"; at: number },
  scale: number,
  stack: string,
) {
  const places = [
    ["left", paper.left, 0],
    ["center", (paper.left + paper.right) / 2, 0.5],
    ["right", paper.right, 1],
  ] as const;
  for (const [name, x, share] of places) {
    const lines = sections[name];
    const total = lines.reduce((sum, line) => sum + lineHeight(line, scale), 0);
    let top = edge.from === "top" ? edge.at : edge.at - total;
    for (const line of lines) {
      const height = lineHeight(line, scale);
      drawLine(ctx, line, { x, baseline: top + height * 0.8, share }, scale, stack);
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
): void {
  const pair = headerFooterPair(saved, numbering);
  const scale = saved.scaleWithDoc ? paper.scale : 1;
  const now = new Date();
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  if (pair.header) {
    const at = saved.headerMargin * PX_PER_INCH;
    const sections = parseXlsxHeaderCodes(pair.header, numbering, now, saved.themeSlots);
    drawBlock(ctx, sections, paper, { from: "top", at }, scale, fontStack);
  }
  if (pair.footer) {
    const at = paper.height - saved.footerMargin * PX_PER_INCH;
    const sections = parseXlsxHeaderCodes(pair.footer, numbering, now, saved.themeSlots);
    drawBlock(ctx, sections, paper, { from: "bottom", at }, scale, fontStack);
  }
  ctx.restore();
}
