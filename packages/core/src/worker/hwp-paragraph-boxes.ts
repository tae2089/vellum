import { HWP_PARA_SPACING_PER_PT } from "./hwp-edit-helpers.js";
import type { HwpParagraphBox, RhwpEditableDocument } from "./hwp-edit-types.js";

interface RawPageInfo {
  width?: number;
  height?: number;
  marginLeft?: number;
  marginRight?: number;
  marginTop?: number;
  bodyLeft?: number;
  bodyRight?: number;
}

interface RawLayoutRun {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  fontSize?: number;
  secIdx?: number;
  paraIdx?: number;
}

interface BoxAccumulator {
  pageIndex: number;
  minY: number;
  maxY: number;
  maxFontSize: number;
  pageWidth: number;
  pageHeight: number;
  bodyLeft: number;
  bodyWidth: number;
}

const DEFAULT_WIDTH = 793.7;
const DEFAULT_HEIGHT = 1122.5;
const MAX_SCAN_PAGES = 50;
const MAX_PARAGRAPHS = 500;

function positive(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : fallback;
}

function nonNegative(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : fallback;
}

function parsePageGeometry(doc: RhwpEditableDocument, pageIndex: number) {
  let raw: RawPageInfo = {};
  try {
    raw = JSON.parse(doc.getPageInfo(pageIndex)) as RawPageInfo;
  } catch {
    // Use default A4 geometry when metadata cannot be parsed.
  }
  const width = positive(raw.width, DEFAULT_WIDTH);
  const height = positive(raw.height, DEFAULT_HEIGHT);
  const marginLeft = nonNegative(raw.marginLeft, width * 0.14);
  const marginRight = nonNegative(raw.marginRight, width * 0.14);
  const marginTop = nonNegative(raw.marginTop, height * 0.08);
  const bodyLeft = nonNegative(raw.bodyLeft, marginLeft);
  const bodyRight = positive(raw.bodyRight, width - marginRight);
  const bodyWidth = Math.max(width * 0.25, bodyRight - bodyLeft);
  return { width, height, marginTop, bodyLeft, bodyWidth };
}

function accumulateRun(
  map: Map<number, BoxAccumulator>,
  run: RawLayoutRun,
  safeSection: number,
  pageIndex: number,
  geom: ReturnType<typeof parsePageGeometry>,
): void {
  if (typeof run.paraIdx !== "number") return;
  if (typeof run.secIdx === "number" && run.secIdx !== safeSection) return;
  const y = nonNegative(run.y, 0);
  const h = positive(run.h, 14);
  const fs = positive(run.fontSize, h);
  const existing = map.get(run.paraIdx);
  if (existing) {
    existing.minY = Math.min(existing.minY, y);
    existing.maxY = Math.max(existing.maxY, y + h);
    existing.maxFontSize = Math.max(existing.maxFontSize, fs);
    return;
  }
  map.set(run.paraIdx, {
    pageIndex,
    minY: y,
    maxY: y + h,
    maxFontSize: fs,
    pageWidth: geom.width,
    pageHeight: geom.height,
    bodyLeft: geom.bodyLeft,
    bodyWidth: geom.bodyWidth,
  });
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function toNormalizedBox(
  acc: BoxAccumulator,
  sectionIndex: number,
  paraIndex: number,
): HwpParagraphBox {
  const x = clampUnit(acc.bodyLeft / acc.pageWidth);
  const width = clampUnit(acc.bodyWidth / acc.pageWidth);
  const y = clampUnit(acc.minY / acc.pageHeight);
  const rawHeight = Math.max(acc.maxY - acc.minY, acc.maxFontSize * 1.4, 20);
  const height = Math.min(1 - y, rawHeight / acc.pageHeight);
  return {
    pageIndex: acc.pageIndex,
    sectionIndex,
    paraIndex,
    x,
    y,
    width: Math.min(1 - x, width),
    height,
    fontSizeRatio: acc.maxFontSize / acc.pageHeight,
  };
}

function makeFallbackBox(
  prev: HwpParagraphBox | null,
  geom: ReturnType<typeof parsePageGeometry>,
  sectionIndex: number,
  paraIndex: number,
): HwpParagraphBox {
  const fontSizeRatio = prev?.fontSizeRatio ?? 13.3 / geom.height;
  const height = Math.max(fontSizeRatio * 1.8, 0.022);
  const x = prev?.x ?? clampUnit(geom.bodyLeft / geom.width);
  const width = prev?.width ?? clampUnit(geom.bodyWidth / geom.width);
  const nextY = prev ? prev.y + prev.height + 0.008 : geom.marginTop / geom.height;
  const y = Math.min(0.92, Math.max(0.02, nextY));
  return {
    pageIndex: prev?.pageIndex ?? 0,
    sectionIndex,
    paraIndex,
    x,
    y,
    width,
    height: Math.min(1 - y, height),
    fontSizeRatio,
  };
}

function roundSpacingPt(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round((raw / HWP_PARA_SPACING_PER_PT) * 10) / 10;
}

function readParaSpacingPt(
  doc: RhwpEditableDocument,
  sectionIndex: number,
  paraIndex: number,
): { spacingBeforePt: number; spacingAfterPt: number } {
  if (typeof doc.getParaPropertiesAt !== "function") {
    return { spacingBeforePt: 0, spacingAfterPt: 0 };
  }
  try {
    const parsed = JSON.parse(doc.getParaPropertiesAt(sectionIndex, paraIndex)) as {
      spacingBeforeRaw?: unknown;
      spacingAfterRaw?: unknown;
    };
    return {
      spacingBeforePt: roundSpacingPt(parsed.spacingBeforeRaw),
      spacingAfterPt: roundSpacingPt(parsed.spacingAfterRaw),
    };
  } catch {
    return { spacingBeforePt: 0, spacingAfterPt: 0 };
  }
}

/**
 * Computes normalized `[0..1]` editable paragraph boxes from `@rhwp/core` layout runs.
 * Empty paragraphs without runs receive a deterministic fallback slot directly below
 * the preceding paragraph so newly inserted paragraphs stay clickable and editable in place.
 */
export function readParagraphBoxes(
  doc: RhwpEditableDocument,
  sectionIndex: number,
  paragraphCount: number,
): HwpParagraphBox[] | undefined {
  if (typeof doc.getPageTextLayout !== "function") return undefined;
  const pageCount = Math.min(MAX_SCAN_PAGES, Math.max(1, doc.pageCount()));
  const byPara = new Map<number, BoxAccumulator>();
  const firstGeom = parsePageGeometry(doc, 0);

  for (let p = 0; p < pageCount; p++) {
    const geom = p === 0 ? firstGeom : parsePageGeometry(doc, p);
    let runs: RawLayoutRun[] = [];
    try {
      const parsed = JSON.parse(doc.getPageTextLayout(p)) as { runs?: RawLayoutRun[] };
      runs = Array.isArray(parsed.runs) ? parsed.runs : [];
    } catch {
      continue;
    }
    for (const run of runs) {
      accumulateRun(byPara, run, sectionIndex, p, geom);
    }
  }

  const limit = Math.min(paragraphCount, MAX_PARAGRAPHS);
  const boxes: HwpParagraphBox[] = [];
  let prev: HwpParagraphBox | null = null;
  for (let i = 0; i < limit; i++) {
    const acc = byPara.get(i);
    const spacing = readParaSpacingPt(doc, sectionIndex, i);
    const box: HwpParagraphBox = {
      ...(acc
        ? toNormalizedBox(acc, sectionIndex, i)
        : makeFallbackBox(prev, firstGeom, sectionIndex, i)),
      ...spacing,
    };
    boxes.push(box);
    prev = box;
  }
  return boxes;
}
