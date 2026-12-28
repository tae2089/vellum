import { graphemes } from "../../graphemes.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import {
  measurePptxRunText,
  type PptxPositionedRun,
  type PptxTextMeasurer,
} from "./pptx-text-layout.js";
import type { PptxTextBox } from "./pptx-types.js";
import type { PptxLaidOutLine } from "./pptx-wrap.js";

export interface BodyTextOptions {
  anchorCenter?: boolean;
  rotation?: number;
  arch?: boolean;
  /** `rtlCol`: columns fill from the right. */
  rtlCol?: boolean;
  /** `vertOverflow="clip"`: text outside the box is not painted. */
  clip?: boolean;
  /** `vertOverflow="ellipsis"`: the text that does not fit is replaced by "…". */
  ellipsis?: boolean;
  /** `upright`: the text stays level when the shape is rotated. */
  upright?: boolean;
}
export function bodyTextOptions(header: string, body: string): BodyTextOptions | undefined {
  const isSet = (name: string) => ["true", "1"].includes(getXmlAttr(header, name) ?? "");
  const anchorCenter = isSet("anchorCtr");
  const rtlCol = isSet("rtlCol");
  const degrees = Number.parseFloat(getXmlAttr(header, "rot") ?? "0") / 60000;
  const rotation = Number.isFinite(degrees) ? degrees : 0;
  const warp = matchTagBlocks(body, "a:prstTxWarp")[0];
  const arch = Boolean(warp && getXmlAttr(warp.header, "prst") === "textArchUp");
  const overflow = getXmlAttr(header, "vertOverflow");
  const clip = overflow === "clip";
  const ellipsis = overflow === "ellipsis";
  const upright = isSet("upright");
  if (!(anchorCenter || rotation || arch || rtlCol || clip || ellipsis || upright))
    return undefined;
  const flags = {
    ...(rtlCol ? { rtlCol } : {}),
    ...(clip ? { clip } : {}),
    ...(ellipsis ? { ellipsis } : {}),
    ...(upright ? { upright } : {}),
  };
  return { anchorCenter, rotation, arch, ...flags };
}

function glyphs(line: PptxLaidOutLine, measure: PptxTextMeasurer) {
  const out: PptxPositionedRun[] = [];
  for (const run of line.runs) {
    for (const text of graphemes(run.text)) {
      const width = measurePptxRunText(text, run.fontSize, run, measure);
      out.push({ ...run, text, width, x: 0 });
    }
  }
  return out;
}

function distribute(
  line: PptxLaidOutLine,
  width: number,
  measure: PptxTextMeasurer,
  archHeight: number,
) {
  const runs = glyphs(line, measure);
  if (runs.length < 2) return;
  // Trailing spaces of a wrapped line take no slot: the last visible glyph ends at `width`.
  let visible = runs.length;
  while (visible > 1 && runs[visible - 1]?.text === " ") visible -= 1;
  const used = runs.slice(0, visible).reduce((a, r) => a + r.width, 0);
  const gap = visible > 1 ? Math.max(0, (width - used) / (visible - 1)) : 0;
  let x = 0;
  for (const run of runs) {
    run.x = x;
    if (archHeight) {
      const t = Math.min(1, (x + run.width / 2) / width);
      run.drawY = archHeight * (1 - Math.sin(Math.PI * t));
      run.drawAngle = Math.atan((-Math.PI * archHeight * Math.cos(Math.PI * t)) / width);
    }
    x += run.width + gap;
  }
  line.runs = runs;
  line.width = visible < runs.length ? (runs[visible]?.x ?? width) - gap : x - gap;
  line.height += archHeight;
  line.positioned = true;
}

function stack(line: PptxLaidOutLine, measure: PptxTextMeasurer) {
  const runs = glyphs(line, measure);
  let width = 0,
    height = 0;
  for (const run of runs) {
    width = Math.max(width, run.width);
    run.drawY = height;
    height += run.fontSize * 1.1;
  }
  for (const run of runs) run.x = (width - run.width) / 2;
  line.runs = runs;
  line.width = width;
  line.height = height;
  line.positioned = true;
}

interface Frame {
  innerX: number;
  colW: number;
  innerH: number;
  startY: number;
  cols: number;
}
export function placeBodyText(
  box: PptxTextBox,
  lines: PptxLaidOutLine[],
  frame: Frame,
  measure: PptxTextMeasurer,
) {
  if (!lines.length) return;
  const vertical = box.vert === "wordArtVert" || box.vert === "wordArtVertRtl";
  const archHeight = box.bodyText?.arch ? Math.min(frame.colW / 4, frame.innerH * 0.5) : 0;
  let left = Infinity,
    right = -Infinity;
  for (const line of lines) {
    if (vertical) {
      stack(line, measure);
      line.x = Number.isFinite(right) ? right + 2 : frame.innerX;
      line.y = frame.startY;
    } else if (!line.hasTabs && (line.align === "distributed" || archHeight)) {
      const used = line.x - frame.innerX + (line.marginRight ?? 0);
      const width = Math.max(1, frame.colW - used);
      distribute(line, width, measure, archHeight);
    }
    left = Math.min(left, line.x);
    right = Math.max(right, line.x + line.width);
  }
  if (frame.cols === 1 && box.bodyText?.anchorCenter) {
    centerLines(lines, frame, left, right);
  }
  if (vertical || archHeight)
    return lines.reduce((h, l) => Math.max(h, l.y + l.height - frame.startY), 0);
}

/**
 * The frame text is drawn in. Glyphs are never mirrored, but flipping a shape top to bottom
 * turns its text by half a turn, as PowerPoint does (#2484).
 */
export function textFrame(box: PptxTextBox): PptxTextBox {
  if (box.bodyText?.upright) return { ...box, flipH: false, flipV: false, rot: 0 };
  const rot = box.flipV ? ((box.rot ?? 0) + 180) % 360 : box.rot;
  return { ...box, flipH: false, flipV: false, ...(rot === undefined ? {} : { rot }) };
}

/**
 * The box text is laid out in. Upright text in a shape turned by about a quarter fills the
 * shape as it looks, so width and height trade places around the same center.
 */
export function textLayoutBox(box: PptxTextBox): PptxTextBox {
  const turn = (((box.rot ?? 0) % 180) + 180) % 180;
  if (!box.bodyText?.upright || turn <= 45 || turn > 135) return box;
  const shift = (box.width - box.height) / 2;
  return {
    ...box,
    x: box.x + shift,
    y: box.y - shift,
    width: box.height,
    height: box.width,
  };
}

/** Degrees by which `vert` turns the lines of a text box. */
export function verticalTurn(vert: string | undefined): number {
  if (vert === "vert270") return -90;
  return vert === "vert" || vert === "eaVert" || vert === "mongolianVert" ? 90 : 0;
}

/** Degrees by which laid-out text is turned about the box center, as it is drawn (#2583). */
export function textRotation(box: PptxTextBox) {
  return (textFrame(box).rot ?? 0) + (box.bodyText?.rotation ?? 0) + verticalTurn(box.vert);
}

function centerLines(lines: PptxLaidOutLine[], frame: Frame, left: number, right: number) {
  const dx = frame.innerX + (frame.colW - left - right) / 2;
  for (const line of lines) {
    line.x += dx;
    if (line.markerX !== undefined) line.markerX += dx;
  }
}
