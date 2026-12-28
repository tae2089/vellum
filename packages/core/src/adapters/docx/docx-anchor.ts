import type { DocxLayoutPage, LayoutImage } from "./docx-layout-types.js";
import type { WrapSide } from "./docx-page/float-segments.js";
import type { DocxBlock, DocxImageBlock } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks } from "./docx-xml.js";

export interface DocxAnchor {
  relative: string;
  align: string;
  offset: number;
  wrap: "square" | "none" | "topBottom";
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
  return {
    relative: getXmlAttr(position?.header ?? "", "relativeFrom") ?? "column",
    align: matchTagBlocks(body, "wp:align")[0]?.body.trim() ?? (offset ? "offset" : "right"),
    offset: points(offset?.body),
    wrap: anchor.body.includes("<wp:wrapNone")
      ? "none"
      : anchor.body.includes("<wp:wrapTopAndBottom")
        ? "topBottom"
        : "square",
    ...wrapSide(anchor.body),
    behind: /^(?:1|true|on)$/.test(getXmlAttr(anchor.header, "behindDoc") ?? ""),
    left: points(getXmlAttr(anchor.header, "distL"), 10),
    right: points(getXmlAttr(anchor.header, "distR"), 10),
    top: points(getXmlAttr(anchor.header, "distT")),
    bottom: points(getXmlAttr(anchor.header, "distB"), 6),
  };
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
    if (block.kind === "image" && block.floating) before.push(block);
    else after.push(block);
  }
  return [...before, ...blocks, ...after];
}

interface Frame {
  current: DocxLayoutPage;
  widthPt: number;
  marginLeft: number;
  contentWidth: number;
  columnWidth: number;
  y: number;
}
export function anchoredImage(
  img: DocxImageBlock,
  frame: Frame,
  columnLeft: number,
  width: number,
  height: number,
): LayoutImage {
  const a = img.anchor;
  const { y } = frame;
  const page = a?.relative === "page",
    margin = a?.relative === "margin";
  const start = page ? 0 : margin ? frame.marginLeft : columnLeft;
  const span = page ? frame.widthPt : margin ? frame.contentWidth : frame.columnWidth;
  const free = span - width;
  const x = start + horizontalOffset(a, free);
  const image: LayoutImage = { ...img, x, y, width, height, behindDoc: a?.behind };
  if (a?.wrap === "none") return image;
  const top = a?.top ?? 0,
    bottom = a?.bottom ?? 6;
  const left = a?.left ?? 10,
    right = a?.right ?? 10;
  frame.current.frameRects ??= [];
  frame.current.frameRects.push({
    x: a?.wrap === "topBottom" ? columnLeft : x - left,
    y: y - top,
    width: a?.wrap === "topBottom" ? frame.columnWidth : width + left + right,
    height: height + top + bottom,
    ...(a?.wrap === "square" && a.wrapText ? { side: a.wrapText } : {}),
  });
  return image;
}

function horizontalOffset(a: DocxAnchor | undefined, free: number) {
  if (a?.align === "offset") return a.offset;
  if (a?.align === "center") return free / 2;
  if (a?.align === "left") return 0;
  return free;
}
