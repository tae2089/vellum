import type { PageLink } from "../../types.js";
import { isSafeExternalUrl } from "../../url-policy.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { normalizeZipPath } from "./pptx-helpers.js";
import { type PptxRichTableCell, resolveCellVertAngle } from "./pptx-table-cell.js";
import { pushPptxTableSpans } from "./pptx-table-render.js";
import { getPptxSpanMeasurer, transformPptxLineRect } from "./pptx-text-render.js";
import type { PptxImage, PptxSlide, PptxTable, PptxTextBox } from "./pptx-types.js";
import {
  layoutPptxTextBoxLines,
  type PptxLaidOutLine,
  type PptxPositionedRun,
} from "./pptx-wrap.js";

/** Parses OOXML `.rels`, preserving external URI targets verbatim (#1597). */
export function parsePptxRels(xml: string, baseDir: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (!id || !target) continue;
    const mode = getXmlAttr(rel.header, "TargetMode")?.toLowerCase();
    if (mode === "external" || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
      rels.set(id, target);
    } else {
      rels.set(id, normalizeZipPath(baseDir, target));
    }
  }
  return rels;
}

export interface PptxResolvedLink {
  /** The author's screen tip for this link (`a:hlinkClick/@tooltip`). */
  tooltip?: string;
  hyperlink?: string;
  destSlidePath?: string;
  destSlideIndex?: number;
}

const SHOW_JUMP = /hlinkshowjump\?jump=(nextslide|previousslide|firstslide|lastslide)$/;

/** Parses `<a:hlinkClick>` from an `<a:rPr>` body and resolves external URI or slide-jump target (#1597). */
export function parsePptxRunLink(
  rPrBody: string,
  rels?: ReadonlyMap<string, string>,
): PptxResolvedLink {
  const hl = matchTagBlocks(rPrBody, "a:hlinkClick")[0];
  if (!hl) return {};
  const rId = getXmlAttr(hl.header, "r:id");
  const action = getXmlAttr(hl.header, "action")?.toLowerCase() ?? "";
  const tip = getXmlAttr(hl.header, "tooltip");
  const extra = tip ? { tooltip: decodeXmlEntities(tip) } : {};
  // Slide show moves name no relationship; they are resolved against the slide later (#2826).
  const jump = SHOW_JUMP.exec(action)?.[1];
  if (jump) return { destSlidePath: `jump:${jump}`, ...extra };
  const rawTarget = rId ? rels?.get(rId) : undefined;
  if (!rawTarget) return {};
  if (action.includes("hlinksldjump") || /\/slides\/slide\d+\.xml$/i.test(`/${rawTarget}`)) {
    return { destSlidePath: rawTarget.replace(/^\/+/, "").toLowerCase(), ...extra };
  }
  if (isSafeExternalUrl(rawTarget)) {
    return { hyperlink: rawTarget, ...extra };
  }
  return {};
}

export function parseObjectLink(xml: string, rels: ReadonlyMap<string, string>): PptxResolvedLink {
  const props = matchTagBlocks(xml, "p:cNvPr")[0];
  return props ? parsePptxRunLink(props.body, rels) : {};
}

type SlideTargets = { byPath: ReadonlyMap<string, number>; at: number; count: number };

function showJumpIndex(jump: string, at: number, count: number): number | undefined {
  if (jump === "jump:firstslide") return 0;
  if (jump === "jump:lastslide") return count - 1;
  const next = jump === "jump:nextslide" ? at + 1 : at - 1;
  return next >= 0 && next < count ? next : undefined;
}

/**
 * Master and layout shapes are one object on every slide that shows them, so a target is written
 * to a copy that belongs to this slide (#2826).
 */
function withJumpTarget<T extends PptxResolvedLink>(target: T, slides: SlideTargets): T {
  const path = target.destSlidePath;
  if (!path) return target;
  const index = path.startsWith("jump:")
    ? showJumpIndex(path, slides.at, slides.count)
    : slides.byPath.get(path.toLowerCase());
  const copy = { ...target };
  delete copy.destSlideIndex;
  if (index !== undefined) copy.destSlideIndex = index;
  return copy;
}

/** Maps a list, keeping the list itself when no item changed. */
function mapChanged<T>(items: T[], map: (item: T) => T): T[] {
  const next = items.map(map);
  return next.some((item, i) => item !== items[i]) ? next : items;
}

function paragraphsWithTargets(
  paragraphs: PptxTextBox["paragraphs"],
  slides: SlideTargets,
): PptxTextBox["paragraphs"] {
  return mapChanged(paragraphs, (paragraph) => {
    if (!paragraph.runs) return paragraph;
    const runs = mapChanged(paragraph.runs, (run) => withJumpTarget(run, slides));
    return runs === paragraph.runs ? paragraph : { ...paragraph, runs };
  });
}

function boxWithTargets(box: PptxTextBox, slides: SlideTargets): PptxTextBox {
  const linked = withJumpTarget(box, slides);
  const paragraphs = paragraphsWithTargets(linked.paragraphs, slides);
  return paragraphs === linked.paragraphs ? linked : { ...linked, paragraphs };
}

function tableWithTargets(table: PptxTable, slides: SlideTargets): PptxTable {
  if (!table.cells) return table;
  const cells = mapChanged(table.cells, (row) =>
    mapChanged(row, (cell) => {
      const { paragraphs } = cell as PptxRichTableCell;
      if (!paragraphs) return cell;
      const next = paragraphsWithTargets(paragraphs, slides);
      return next === paragraphs ? cell : { ...cell, paragraphs: next };
    }),
  );
  return cells === table.cells ? table : { ...table, cells };
}

/** Resolves internal `destSlidePath` entries on all parsed slides to visible 0-based slide indices (#1597). */
export function resolvePptxSlideJumpTargets(
  slides: readonly PptxSlide[],
  visibleIndexByPath: ReadonlyMap<string, number>,
): void {
  for (const [at, slide] of slides.entries()) {
    const targets = { byPath: visibleIndexByPath, at, count: slides.length };
    slide.images = mapChanged(slide.images, (image) => withJumpTarget(image, targets));
    slide.tables = mapChanged(slide.tables, (table) => tableWithTargets(table, targets));
    slide.textBoxes = mapChanged(slide.textBoxes, (box) => boxWithTargets(box, targets));
  }
}

function transformBoxRect(
  x: number,
  y: number,
  w: number,
  h: number,
  box: PptxTextBox | PptxImage,
): { x: number; y: number; w: number; h: number } {
  if (!box.rot && !box.flipH && !box.flipV) return { x, y, w, h };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const rad = ((box.rot ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const sx = box.flipH ? -1 : 1;
  const sy = box.flipV ? -1 : 1;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [px, py] of [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ]) {
    const dx = ((px ?? 0) - cx) * sx;
    const dy = ((py ?? 0) - cy) * sy;
    const rx = cx + dx * cos - dy * sin;
    const ry = cy + dx * sin + dy * cos;
    minX = Math.min(minX, rx);
    minY = Math.min(minY, ry);
    maxX = Math.max(maxX, rx);
    maxY = Math.max(maxY, ry);
  }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

type Rect = { x: number; y: number; w: number; h: number };
type AddLink = (target: PptxResolvedLink, r: Rect) => void;

function hasTarget(target: PptxResolvedLink): boolean {
  return Boolean(target.hyperlink) || target.destSlideIndex !== undefined;
}

function collectTableLinks(
  table: PptxTable,
  measurer: ReturnType<typeof getPptxSpanMeasurer>,
  add: AddLink,
): void {
  const linked = table.cells?.some((row) =>
    row.some((cell) =>
      (cell as PptxRichTableCell).paragraphs?.some((p) => p.runs?.some(hasTarget)),
    ),
  );
  if (!linked) return;
  pushPptxTableSpans(
    table,
    (_text, x, y, w, h, _size, row, col, line) => {
      if (!line) return;
      const angle = resolveCellVertAngle(table.cells?.[row]?.[col]?.vert);
      for (const run of line.runs) {
        if (!hasTarget(run)) continue;
        if (angle === 0) add(run, { x: x + run.x, y, w: run.width, h });
        else add(run, { x, y: y + (angle > 0 ? run.x : h - run.x - run.width), w, h: run.width });
      }
    },
    measurer,
  );
}

/** Builds normalized PageLink hit regions for a PPTX slide. */
export function buildPptxSlideLinks(
  slide: PptxSlide,
  slideW: number,
  slideH: number,
  fontFamily?: string,
): PageLink[] {
  const links: PageLink[] = [];
  const measurer = getPptxSpanMeasurer(fontFamily);
  const add: AddLink = (target, r) => {
    if (!hasTarget(target) || (target.hyperlink && !isSafeExternalUrl(target.hyperlink))) return;
    links.push({
      id: `pptx-link-${slide.slideIndex}-${links.length}`,
      pageIndex: slide.slideIndex,
      rect: { left: r.x / slideW, top: r.y / slideH, width: r.w / slideW, height: r.h / slideH },
      uri: target.destSlideIndex !== undefined ? null : (target.hyperlink ?? null),
      destPageIndex: target.destSlideIndex ?? null,
      ...(target.tooltip ? { tooltip: target.tooltip } : {}),
    });
  };
  // Object regions precede text links so a run can override its parent shape.
  for (const obj of [...slide.images, ...slide.textBoxes]) {
    if (hasTarget(obj)) add(obj, transformBoxRect(obj.x, obj.y, obj.width, obj.height, obj));
  }
  for (const box of slide.textBoxes) {
    if (!box.paragraphs.some((p) => p.runs?.some(hasTarget))) continue;
    for (const line of layoutPptxTextBoxLines(box, measurer)) {
      for (const run of line.runs) {
        if (hasTarget(run)) add(run, runLinkBounds(line, run, box));
      }
    }
  }
  for (const table of slide.tables) collectTableLinks(table, measurer, add);
  return links;
}

function runLinkBounds(line: PptxLaidOutLine, run: PptxPositionedRun, box: PptxTextBox) {
  return transformPptxLineRect(
    line.x + run.x,
    line.y + (run.drawY ?? 0),
    Math.max(1, run.width),
    line.positioned ? run.fontSize * 1.1 : line.height,
    box,
  );
}
