import type { DocxPageSetup } from "../docx-types.js";
import { getXmlAttr, matchTagBlocks } from "../docx-xml.js";

const SIDES = ["top", "bottom", "left", "right"] as const;
type Side = (typeof SIDES)[number];

interface BorderSettings {
  display?: string;
  offsetFrom: string;
  sides: Partial<Record<Side, { style: string; space?: number }>>;
}

type Bordered = DocxPageSetup & { borderSettings?: BorderSettings };

/** Reads what `w:pgBorders` says beyond color and width (#2509). */
export function markPageBorders(
  sections: Array<{ pageSetup: DocxPageSetup; sectPrXml?: string }>,
): void {
  for (const section of sections) {
    const block = matchTagBlocks(section.sectPrXml ?? "", "w:pgBorders")[0];
    if (!block) continue;
    const sides: BorderSettings["sides"] = {};
    for (const side of SIDES) {
      const header = new RegExp(`<w:${side}\\b[^>]*>`).exec(block.body)?.[0];
      if (!header) continue;
      const space = getXmlAttr(header, "w:space");
      sides[side] = {
        style: getXmlAttr(header, "w:val") ?? "single",
        ...(space === null ? {} : { space: Number(space) || 0 }),
      };
    }
    const display = getXmlAttr(block.header, "w:display");
    (section.pageSetup as Bordered).borderSettings = {
      offsetFrom: getXmlAttr(block.header, "w:offsetFrom") ?? "text",
      sides,
      ...(display ? { display } : {}),
    };
  }
}

export interface BorderLine {
  color: string;
  sizePt: number;
  style: "single" | "dashed" | "dotted" | "double" | "triple" | "wave" | "doubleWave";
  from: [number, number];
  to: [number, number];
}

function lineStyle(value = "single"): BorderLine["style"] {
  if (value === "double" || value === "triple" || value === "wave") return value;
  if (value === "doubleWave") return value;
  if (value.startsWith("dash") || value.startsWith("dot"))
    return value.startsWith("dot") && !value.includes("ash") ? "dotted" : "dashed";
  return "single";
}

/** Distance of a border from its page edge. */
function inset(setup: Bordered, side: Side): number {
  const settings = setup.borderSettings;
  const space = settings?.sides[side]?.space;
  if (space === undefined) return 12;
  if (settings?.offsetFrom === "page") return space;
  const margin = {
    top: setup.marginTop,
    bottom: setup.marginBottom,
    left: setup.marginLeft,
    right: setup.marginRight,
  }[side];
  return Math.max(0, margin - space);
}

function shownOn(display: string | undefined, pageNumber: number): boolean {
  if (display === "firstPage") return pageNumber === 1;
  return display !== "notFirstPage" || pageNumber > 1;
}

/** The border lines of a page; `pageNumber` counts within the section from 1. */
export function pageBorderPlan(
  setup: DocxPageSetup,
  width: number,
  height: number,
  pageNumber: number,
): (Partial<Record<Side, BorderLine>> & { top: BorderLine }) | undefined {
  const borders = setup.pageBorders;
  const settings = (setup as Bordered).borderSettings;
  if (!borders || !shownOn(settings?.display, pageNumber)) return undefined;
  const [x1, x2] = [inset(setup, "left"), width - inset(setup, "right")];
  const [y1, y2] = [inset(setup, "top"), height - inset(setup, "bottom")];
  const ends: Record<Side, [[number, number], [number, number]]> = {
    top: [
      [x1, y1],
      [x2, y1],
    ],
    bottom: [
      [x1, y2],
      [x2, y2],
    ],
    left: [
      [x1, y1],
      [x1, y2],
    ],
    right: [
      [x2, y1],
      [x2, y2],
    ],
  };
  const lines: Partial<Record<Side, BorderLine>> = {};
  for (const side of SIDES) {
    const edge = borders[side];
    if (!edge) continue;
    const [from, to] = ends[side];
    lines[side] = {
      color: edge.color,
      sizePt: edge.sizePt,
      style: lineStyle(settings?.sides[side]?.style),
      from,
      to,
    };
  }
  return lines as Partial<Record<Side, BorderLine>> & { top: BorderLine };
}

/** Where the strokes of a style lie beside the line, in widths of one stroke. */
const STROKES: Partial<Record<BorderLine["style"], number[]>> = {
  double: [-1, 1],
  triple: [-2, 0, 2],
  doubleWave: [-2, 2],
};

/** Half a wave along the line and the height of one, in widths of the stroke. */
const WAVE_STEP = 3;
const WAVE_HEIGHT = 1.2;

/** The points of a stroke from `from` to `to`, moved `offset` across; a wave zigzags smoothly. */
function path(line: BorderLine, offset: number): Array<[number, number]> {
  const { from, to, sizePt, style } = line;
  const vertical = from[0] === to[0];
  const at = (along: number, across: number): [number, number] =>
    vertical ? [from[0] + across, along] : [along, from[1] + across];
  const [start, end] = vertical ? [from[1], to[1]] : [from[0], to[0]];
  if (style !== "wave" && style !== "doubleWave") return [at(start, offset), at(end, offset)];
  const step = Math.max(2, sizePt * WAVE_STEP) / 4;
  const count = Math.max(1, Math.ceil((end - start) / step));
  return Array.from({ length: count + 1 }, (_, i) => {
    const swing = Math.sin((i * Math.PI) / 4) * sizePt * WAVE_HEIGHT;
    return at(start + ((end - start) * i) / count, offset + swing);
  });
}

/** Strokes one border; a double or triple line is strokes a width apart. */
export function drawBorderLine(ctx: CanvasRenderingContext2D, line: BorderLine): void {
  const { sizePt, style } = line;
  ctx.strokeStyle = line.color;
  ctx.lineWidth = sizePt;
  ctx.setLineDash(
    style === "dashed" ? [sizePt * 4, sizePt * 3] : style === "dotted" ? [sizePt, sizePt] : [],
  );
  for (const offset of STROKES[style] ?? [0]) {
    ctx.beginPath();
    for (const [i, [x, y]] of path(line, offset * sizePt).entries()) {
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);
}
