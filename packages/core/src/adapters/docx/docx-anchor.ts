import type { DocxLayoutPage, LayoutCell } from "./docx-layout-types.js";
import type { EarlyFloats } from "./docx-page/early-floats.js";
import type { WrapSide } from "./docx-page/float-segments.js";
import { isVisibleBorderSide } from "./docx-table-borders.js";
import type { DocxBlock } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

export interface DocxAnchor {
  relative: string;
  align: string;
  offset: number;
  /** `wp:positionV`; without it the object stays level with its paragraph. */
  vertical?: { relative: string; align?: string; offset: number };
  wrap: "square" | "none" | "topBottom";
  /** `wp:wrapPolygon` of a tight or through wrap, as fractions of the object (#3413). */
  outline?: Array<[number, number]>;
  /** `wp:wrapThrough`: text also runs into the hollows of the outline (#3725). */
  through?: boolean;
  wrapText?: WrapSide;
  behind: boolean;
  left: number;
  right: number;
  top: number;
  bottom: number;
}
function points(value: string | null | undefined, fallback = 0) {
  const emu = Number.parseInt(value ?? "", 10);
  return Number.isFinite(emu) ? emu / 12700 : fallback;
}

export function parseAnchor(xml: string): DocxAnchor | undefined {
  const anchor = matchTagBlocks(xml, "wp:anchor")[0];
  if (!anchor) return;
  const position = matchTagBlocks(anchor.body, "wp:positionH")[0];
  const body = position?.body ?? "";
  const offset = matchTagBlocks(body, "wp:posOffset")[0];
  const vertical = verticalPosition(anchor.body);
  return {
    ...(vertical ? { vertical } : {}),
    relative: getXmlAttr(position?.header ?? "", "relativeFrom") ?? "column",
    align: matchTagBlocks(body, "wp:align")[0]?.body.trim() ?? (offset ? "offset" : "right"),
    offset: points(offset?.body),
    wrap: anchor.body.includes("<wp:wrapNone")
      ? "none"
      : anchor.body.includes("<wp:wrapTopAndBottom")
        ? "topBottom"
        : "square",
    ...wrapSide(anchor.body),
    ...wrapOutline(anchor.body),
    behind: /^(?:1|true|on)$/.test(getXmlAttr(anchor.header, "behindDoc") ?? ""),
    left: points(getXmlAttr(anchor.header, "distL"), 10),
    right: points(getXmlAttr(anchor.header, "distR"), 10),
    top: points(getXmlAttr(anchor.header, "distT")),
    bottom: points(getXmlAttr(anchor.header, "distB"), 6),
  };
}

function verticalPosition(anchor: string): DocxAnchor["vertical"] {
  const position = matchTagBlocks(anchor, "wp:positionV")[0];
  if (!position) return undefined;
  const align = matchTagBlocks(position.body, "wp:align")[0]?.body.trim();
  return {
    relative: getXmlAttr(position.header, "relativeFrom") ?? "paragraph",
    ...(align ? { align } : {}),
    offset: points(matchTagBlocks(position.body, "wp:posOffset")[0]?.body),
  };
}

/** Polygon coordinates run from 0 to this across the object. */
const OUTLINE_SPAN = 21600;

function wrapOutline(anchor: string): { outline?: Array<[number, number]>; through?: boolean } {
  const polygon =
    /<wp:wrap(?:Tight|Through)\b[\s\S]*?<wp:wrapPolygon\b[\s\S]*?<\/wp:wrapPolygon>/.exec(
      anchor,
    )?.[0];
  const points = [...(polygon ?? "").matchAll(/<wp:(?:start|lineTo)\b[^>]*>/g)].map(
    ([tag]): [number, number] => [
      Number(getXmlAttr(tag, "x")) / OUTLINE_SPAN || 0,
      Number(getXmlAttr(tag, "y")) / OUTLINE_SPAN || 0,
    ],
  );
  if (points.length < 3) return {};
  return { outline: points, ...(anchor.includes("<wp:wrapThrough") ? { through: true } : {}) };
}

function wrapSide(anchor: string): { wrapText?: WrapSide } {
  const value = /<wp:wrap(?:Square|Tight|Through)\b[^>]*\bwrapText="(\w+)"/.exec(anchor)?.[1];
  return value === "bothSides" || value === "left" || value === "right" || value === "largest"
    ? { wrapText: value }
    : {};
}

export function orderAnchors(blocks: DocxBlock[], extras: DocxBlock[]) {
  const before: DocxBlock[] = [],
    after: DocxBlock[] = [];
  for (const block of extras) {
    const floating =
      (block.kind === "image" && block.floating) ||
      ((block.kind === "shape" || block.kind === "chart") && "anchor" in block);
    if (floating) before.push(block);
    else after.push(block);
  }
  return [...before, ...blocks, ...after];
}

interface Frame {
  current: DocxLayoutPage;
  widthPt: number;
  heightPt: number;
  marginLeft: number;
  marginTop: number;
  pageSetup: { marginRight: number; marginBottom: number };
  contentWidth: number;
  columnWidth: number;
  y: number;
  /** Body layout only: notes objects asked above their paragraph. */
  sections?: { early: EarlyFloats };
}

type Span = [start: number, length: number];

/** Word counts pages from 1: odd pages bind on the left. */
function onLeftPage(frame: Frame): boolean {
  return (frame.current.displayPageNumber ?? frame.current.pageIndex + 1) % 2 === 0;
}

function horizontalSpan(frame: Frame, relative: string, columnLeft: number): Span {
  const right = frame.pageSetup.marginRight;
  const leftMargin: Span = [0, frame.marginLeft];
  const rightMargin: Span = [frame.widthPt - right, right];
  if (relative === "page") return [0, frame.widthPt];
  if (relative === "margin") return [frame.marginLeft, frame.contentWidth];
  if (relative === "leftMargin") return leftMargin;
  if (relative === "rightMargin") return rightMargin;
  if (relative === "insideMargin") return onLeftPage(frame) ? rightMargin : leftMargin;
  if (relative === "outsideMargin") return onLeftPage(frame) ? leftMargin : rightMargin;
  return [columnLeft, frame.columnWidth];
}

function verticalSpan(frame: Frame, relative: string): Span {
  const { marginTop, heightPt, y } = frame;
  const bottom = frame.pageSetup.marginBottom;
  if (relative === "page") return [0, heightPt];
  if (relative === "margin") return [marginTop, heightPt - marginTop - bottom];
  if (relative === "topMargin" || relative === "insideMargin") return [0, marginTop];
  if (relative === "bottomMargin" || relative === "outsideMargin")
    return [heightPt - bottom, bottom];
  return [y, 0];
}

function verticalPlace(a: DocxAnchor | undefined, frame: Frame, height: number): number {
  const position = a?.vertical;
  if (!position) return frame.y;
  const [start, length] = verticalSpan(frame, position.relative);
  if (position.align === "center") return start + (length - height) / 2;
  if (position.align === "bottom" || position.align === "outside") return start + length - height;
  return start + (position.align ? 0 : position.offset);
}

type Box = { x: number; y: number; width: number; height: number };

const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** A cell without stated borders is drawn with the default ones. */
function isPaintedCell(cell: LayoutCell): boolean {
  if (cell.shading || !cell.borders) return true;
  return Object.values(cell.borders).some((side) => side && isVisibleBorderSide(side));
}

function coversText(page: DocxLayoutPage, box: Box): boolean {
  // A cell that paints a fill or a line must not be covered either, text or not (#3496).
  if (page.cells.some((cell) => isPaintedCell(cell) && overlaps(cell, box))) return true;
  const lines = [...page.lines, ...page.cells.flatMap((cell) => cell.lines)];
  return lines.some(
    (line) =>
      line.y < box.y + box.height &&
      line.y + line.height > box.y &&
      line.runs.some(
        (run) => line.x + run.x < box.x + box.width && line.x + run.x + run.width > box.x,
      ),
  );
}

/** The room text keeps clear of an object at `x`, `y`. */
function wrapRect(
  a: DocxAnchor | undefined,
  { x, y }: { x: number; y: number },
  width: number,
  height: number,
  column: { left: number; width: number },
) {
  const top = a?.top ?? 0,
    bottom = a?.bottom ?? 6;
  const left = a?.left ?? 10,
    right = a?.right ?? 10;
  const across = a?.wrap === "topBottom";
  const points = a?.outline?.map(([fx, fy]): [number, number] => [x + fx * width, y + fy * height]);
  return {
    x: across ? column.left : x - left,
    y: y - top,
    width: across ? column.width : width + left + right,
    height: height + top + bottom,
    ...(a?.wrap === "square" && a.wrapText ? { side: a.wrapText } : {}),
    ...(points ? { outline: { points, left, right, through: a?.through } } : {}),
  };
}

/** Whether a drawing is placed on its own instead of in the text. */
export function isFloating(block: DocxBlock): boolean {
  return Boolean(
    (block as { anchor?: DocxAnchor }).anchor || (block as { floating?: boolean }).floating,
  );
}

/** Places a floating object and reserves the space text must keep clear of it. */
export function anchoredBox(
  a: DocxAnchor | undefined,
  frame: Frame,
  columnLeft: number,
  width: number,
  height: number,
): { x: number; y: number } {
  const page = frame.current.pageIndex;
  const early = frame.sections?.early;
  const noted = a && early?.take(a, frame.current);
  if (noted) return noted;
  const [start, span] = horizontalSpan(frame, a?.relative ?? "column", columnLeft);
  const x = start + horizontalOffset(a, span - width, onLeftPage(frame));
  let y = verticalPlace(a, frame, height);
  if (a?.wrap === "none") return { x, y };
  const column = { left: columnLeft, width: frame.columnWidth };
  // Text already set cannot be wrapped in this pass: stay level with the paragraph (#2931).
  if (y < frame.y && coversText(frame.current, { x, y, width, height })) {
    const rect = wrapRect(a, { x, y }, width, height, column);
    // Only text is wrapped again; tables keep the object level with its paragraph.
    const overTable = frame.current.cells.some((cell) => overlaps(cell, { x, y, width, height }));
    if (a && !overTable) early?.wanted.set(a, { page, at: { x, y }, rect });
    y = frame.y;
  }
  frame.current.frameRects ??= [];
  frame.current.frameRects.push(wrapRect(a, { x, y }, width, height, column));
  return { x, y };
}

function horizontalOffset(a: DocxAnchor | undefined, free: number, leftPage: boolean) {
  if (a?.align === "offset") return a.offset;
  if (a?.align === "center") return free / 2;
  if (a?.align === "left") return 0;
  if (a?.align === "inside") return leftPage ? free : 0;
  if (a?.align === "outside") return leftPage ? 0 : free;
  return free;
}
