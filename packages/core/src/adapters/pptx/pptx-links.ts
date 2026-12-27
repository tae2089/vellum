import type { PageLink } from "../../types.js";
import { isSafeExternalUrl } from "../../url-policy.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { normalizeZipPath } from "./pptx-helpers.js";
import { getPptxSpanMeasurer } from "./pptx-text-render.js";
import type { PptxSlide, PptxTextBox } from "./pptx-types.js";
import { textRotation } from "./pptx-word-art.js";
import { layoutPptxTextBoxLines } from "./pptx-wrap.js";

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
  hyperlink?: string;
  destSlidePath?: string;
  destSlideIndex?: number;
}

/** Parses `<a:hlinkClick>` from an `<a:rPr>` body and resolves external URI or slide-jump target (#1597). */
export function parsePptxRunLink(
  rPrBody: string,
  rels?: ReadonlyMap<string, string>,
): PptxResolvedLink {
  const hl = matchTagBlocks(rPrBody, "a:hlinkClick")[0];
  if (!hl) return {};
  const rId = getXmlAttr(hl.header, "r:id");
  const action = getXmlAttr(hl.header, "action")?.toLowerCase() ?? "";
  const rawTarget = rId ? rels?.get(rId) : undefined;
  if (!rawTarget) return {};
  if (action.includes("hlinksldjump") || /\/slides\/slide\d+\.xml$/i.test(`/${rawTarget}`)) {
    return { destSlidePath: rawTarget.replace(/^\/+/, "").toLowerCase() };
  }
  if (isSafeExternalUrl(rawTarget)) {
    return { hyperlink: rawTarget };
  }
  return {};
}

function resolveRunsJumpTargets(
  runs: PptxTextBox["paragraphs"][number]["runs"],
  visibleIndexByPath: ReadonlyMap<string, number>,
): void {
  for (const run of runs ?? []) {
    if (!run.destSlidePath) continue;
    const idx = visibleIndexByPath.get(run.destSlidePath.toLowerCase());
    if (idx !== undefined) run.destSlideIndex = idx;
  }
}

/** Resolves internal `destSlidePath` entries on all parsed slides to visible 0-based slide indices (#1597). */
export function resolvePptxSlideJumpTargets(
  slides: readonly PptxSlide[],
  visibleIndexByPath: ReadonlyMap<string, number>,
): void {
  for (const slide of slides) {
    for (const box of slide.textBoxes) {
      for (const para of box.paragraphs) {
        resolveRunsJumpTargets(para.runs, visibleIndexByPath);
      }
    }
  }
}

function transformBoxRect(
  x: number,
  y: number,
  w: number,
  h: number,
  box: PptxTextBox,
): { x: number; y: number; w: number; h: number } {
  const angle = textRotation(box);
  if (!angle && !box.flipH && !box.flipV) return { x, y, w, h };
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const rad = (angle * Math.PI) / 180;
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

function collectBoxLinks(
  box: PptxTextBox,
  slideIndex: number,
  slideW: number,
  slideH: number,
  measurer: ReturnType<typeof getPptxSpanMeasurer>,
  counter: { value: number },
  out: PageLink[],
): void {
  const hasLink = box.paragraphs.some((p) =>
    p.runs?.some((r) => Boolean(r.hyperlink) || r.destSlideIndex !== undefined),
  );
  if (!hasLink) return;
  for (const line of layoutPptxTextBoxLines(box, measurer)) {
    for (const run of line.runs) {
      if (!run.hyperlink && run.destSlideIndex === undefined) continue;
      if (run.hyperlink && !isSafeExternalUrl(run.hyperlink)) continue;
      const r = transformBoxRect(
        line.x + run.x,
        line.y + (run.drawY ?? 0),
        Math.max(1, run.width),
        glyphHeight(line.positioned, run.fontSize, line.height),
        box,
      );
      out.push({
        id: `pptx-link-${slideIndex}-${counter.value++}`,
        pageIndex: slideIndex,
        rect: {
          left: r.x / slideW,
          top: r.y / slideH,
          width: r.w / slideW,
          height: r.h / slideH,
        },
        uri: run.destSlideIndex !== undefined ? null : (run.hyperlink ?? null),
        destPageIndex: run.destSlideIndex ?? null,
      });
    }
  }
}

/** Builds normalized `PageLink` hit regions for a PPTX slide (#1597). */
export function buildPptxSlideLinks(
  slide: PptxSlide,
  slideW: number,
  slideH: number,
  fontFamily?: string,
): PageLink[] {
  const links: PageLink[] = [];
  const measurer = getPptxSpanMeasurer(fontFamily);
  const counter = { value: 0 };
  for (const box of slide.textBoxes) {
    collectBoxLinks(box, slide.slideIndex, slideW, slideH, measurer, counter, links);
  }
  return links;
}

function glyphHeight(positioned: boolean | undefined, size: number, height: number) {
  return positioned ? size * 1.1 : height;
}
