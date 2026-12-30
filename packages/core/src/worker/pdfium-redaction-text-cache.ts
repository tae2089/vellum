import { VellumError } from "../errors.js";
import type { PdfBox } from "./pdfium-redaction.js";
import type { PartialRedactPdfiumModule } from "./pdfium-redaction-partial.js";
import { readSafeCharBox } from "./pdfium-redaction-text.js";

/** Default maximum deterministic work items allowed during partial text redaction (#1722). */
export const DEFAULT_MAX_PARTIAL_REDACT_WORK = 250_000;

const SPATIAL_BUCKET_THRESHOLD = 8;
const SPATIAL_GRID_SIZE = 16;
const MATCH_TOLERANCE_PT = 2;

export interface PageTextWorkBudget {
  maxWorkItems: number;
  workItems: number;
  textReads: number;
  charBoxReads: number;
  invalidations: number;
}

export function createWorkBudget(
  maxWorkItems = DEFAULT_MAX_PARTIAL_REDACT_WORK,
): PageTextWorkBudget {
  return {
    maxWorkItems: Math.max(1, Math.floor(maxWorkItems)),
    workItems: 0,
    textReads: 0,
    charBoxReads: 0,
    invalidations: 0,
  };
}

/**
 * Charges deterministic work units against `budget`, throwing `VellumError` before
 * overflowing so callers can abort without mutating document state (#1722).
 */
export function chargeWork(budget: PageTextWorkBudget, amount: number): void {
  const delta = Math.max(0, amount);
  if (budget.workItems + delta > budget.maxWorkItems) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Partial redaction exceeded work budget (${budget.workItems + delta} > ${budget.maxWorkItems}).`,
      { details: { workItems: budget.workItems + delta, maxWorkItems: budget.maxWorkItems } },
    );
  }
  budget.workItems += delta;
}

interface CharCenter {
  cx: number;
  cy: number;
}

interface SpatialPrefixIndex {
  cells: Map<string, number[]>;
}

function prefixKeyAt(text: string, index: number, length: number): string {
  if (length <= 1 || index + 1 >= text.length) return `1:${text.charCodeAt(index)}`;
  return `2:${text.charCodeAt(index)}:${text.charCodeAt(index + 1)}`;
}

function readCodePointAsUnit(pdfium: PartialRedactPdfiumModule, tp: number, index: number): string {
  const code = pdfium._FPDFText_GetUnicode(tp, index);
  return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD";
}

/**
 * Single-read per-page text cache with lazy spatial prefix indexing and a strict
 * deterministic work budget for partial text redaction (#1722).
 */
export class PageTextCache {
  readonly budget: PageTextWorkBudget;
  private textPage: number;
  private readonly pdfium: PartialRedactPdfiumModule;
  private readonly charBoxPtr: number;
  private pageText: string | null = null;
  private charCount = 0;
  private version = 0;
  private readonly prefix1 = new Map<string, number[]>();
  private readonly prefix2 = new Map<string, number[]>();
  private readonly utf16ToCharIndex: number[] = [];
  private readonly spatialByKey = new Map<string, SpatialPrefixIndex>();
  private readonly centerCache = new Map<number, CharCenter | null>();

  constructor(
    pdfium: PartialRedactPdfiumModule,
    textPage: number,
    charBoxPtr: number,
    options?: { budget?: PageTextWorkBudget; maxWorkItems?: number },
  ) {
    this.pdfium = pdfium;
    this.textPage = textPage;
    this.charBoxPtr = charBoxPtr;
    this.budget = options?.budget ?? createWorkBudget(options?.maxWorkItems);
  }

  getVersion(): number {
    return this.version;
  }

  getTextPage(): number {
    return this.textPage;
  }

  /** Invalidates cached text state; the next lookup re-reads from `textPage` (#1722). */
  invalidate(newTextPage?: number): void {
    if (newTextPage !== undefined) this.textPage = newTextPage;
    this.pageText = null;
    this.charCount = 0;
    this.version += 1;
    this.budget.invalidations += 1;
    this.prefix1.clear();
    this.prefix2.clear();
    this.utf16ToCharIndex.length = 0;
    this.spatialByKey.clear();
    this.centerCache.clear();
  }

  ensureLoaded(): { pageText: string; charCount: number } {
    if (this.pageText !== null) {
      return { pageText: this.pageText, charCount: this.charCount };
    }
    const total = this.textPage ? this.pdfium._FPDFText_CountChars(this.textPage) : 0;
    chargeWork(this.budget, total);
    const units = new Array<string>(total);
    this.utf16ToCharIndex.length = 0;
    let utf16Pos = 0;
    for (let i = 0; i < total; i++) {
      const unit = readCodePointAsUnit(this.pdfium, this.textPage, i);
      units[i] = unit;
      const k1 = prefixKeyAt(unit, 0, 1);
      const list1 = this.prefix1.get(k1);
      if (list1) list1.push(utf16Pos);
      else this.prefix1.set(k1, [utf16Pos]);
      this.utf16ToCharIndex[utf16Pos] = i;
      if (unit.length === 2) this.utf16ToCharIndex[utf16Pos + 1] = i;
      utf16Pos += unit.length;
    }
    const text = units.join("");
    for (let i = 0; i + 1 < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0xdc00 && code <= 0xdfff) continue;
      const k2 = prefixKeyAt(text, i, 2);
      const list2 = this.prefix2.get(k2);
      if (list2) list2.push(i);
      else this.prefix2.set(k2, [i]);
    }
    this.pageText = text;
    this.charCount = total;
    this.budget.textReads += 1;
    return { pageText: text, charCount: total };
  }

  getCharCenter(index: number): CharCenter | null {
    const cached = this.centerCache.get(index);
    if (cached !== undefined) return cached;
    chargeWork(this.budget, 1);
    this.budget.charBoxReads += 1;
    const box = readSafeCharBox(this.pdfium, this.textPage, index, this.charBoxPtr);
    const center = box ? { cx: (box.left + box.right) / 2, cy: (box.bottom + box.top) / 2 } : null;
    this.centerCache.set(index, center);
    return center;
  }

  private getOrBuildSpatialIndex(key: string, indices: number[]): SpatialPrefixIndex {
    const existing = this.spatialByKey.get(key);
    if (existing) return existing;
    const cells = new Map<string, number[]>();
    for (const utf16Idx of indices) {
      const pt = this.getCharCenter(this.utf16ToCharIndex[utf16Idx] ?? utf16Idx);
      if (!pt) continue;
      const gx = Math.floor(pt.cx / SPATIAL_GRID_SIZE);
      const gy = Math.floor(pt.cy / SPATIAL_GRID_SIZE);
      const cellKey = `${gx},${gy}`;
      const bucket = cells.get(cellKey);
      if (bucket) bucket.push(utf16Idx);
      else cells.set(cellKey, [utf16Idx]);
    }
    const built = { cells };
    this.spatialByKey.set(key, built);
    return built;
  }

  private matchesAt(pageText: string, objText: string, utf16Idx: number, objBox: PdfBox): boolean {
    if (utf16Idx < 0 || utf16Idx + objText.length > pageText.length) return false;
    chargeWork(this.budget, 1);
    if (!pageText.startsWith(objText, utf16Idx)) return false;
    const pt = this.getCharCenter(this.utf16ToCharIndex[utf16Idx] ?? utf16Idx);
    if (!pt) return false;
    return (
      pt.cx >= objBox.left - MATCH_TOLERANCE_PT &&
      pt.cx <= objBox.right + MATCH_TOLERANCE_PT &&
      pt.cy >= objBox.bottom - MATCH_TOLERANCE_PT &&
      pt.cy <= objBox.top + MATCH_TOLERANCE_PT
    );
  }

  private findInSpatialCells(
    pageText: string,
    objText: string,
    objBox: PdfBox,
    spatial: SpatialPrefixIndex,
  ): number {
    const minGx = Math.floor((objBox.left - MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
    const maxGx = Math.floor((objBox.right + MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
    const minGy = Math.floor((objBox.bottom - MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
    const maxGy = Math.floor((objBox.top + MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const bucket = spatial.cells.get(`${gx},${gy}`);
        if (!bucket) continue;
        for (const idx of bucket) {
          if (this.matchesAt(pageText, objText, idx, objBox)) return idx;
        }
      }
    }
    return -1;
  }

  /** Finds the starting character index of `objText` located within `objBox`. */
  findObjTextStart(objText: string, objBox: PdfBox): number {
    if (!objText) return -1;
    const { pageText } = this.ensureLoaded();
    if (objText.length > pageText.length) return -1;
    const useTwo = objText.length >= 2;
    const key = prefixKeyAt(objText, 0, useTwo ? 2 : 1);
    const candidates = (useTwo ? this.prefix2 : this.prefix1).get(key);
    if (!candidates || candidates.length === 0) return -1;
    if (candidates.length > SPATIAL_BUCKET_THRESHOLD) {
      const minGx = Math.floor((objBox.left - MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
      const maxGx = Math.floor((objBox.right + MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
      const minGy = Math.floor((objBox.bottom - MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
      const maxGy = Math.floor((objBox.top + MATCH_TOLERANCE_PT) / SPATIAL_GRID_SIZE);
      const cellCount = (maxGx - minGx + 1) * (maxGy - minGy + 1);
      if (cellCount <= candidates.length * 4) {
        const spatial = this.getOrBuildSpatialIndex(key, candidates);
        const found = this.findInSpatialCells(pageText, objText, objBox, spatial);
        return found >= 0 ? (this.utf16ToCharIndex[found] ?? found) : -1;
      }
    }
    for (const idx of candidates) {
      if (this.matchesAt(pageText, objText, idx, objBox)) {
        return this.utf16ToCharIndex[idx] ?? idx;
      }
    }
    return -1;
  }
}

export function createPageTextCache(
  pdfium: PartialRedactPdfiumModule,
  textPage: number,
  charBoxPtr: number,
  options?: { budget?: PageTextWorkBudget; maxWorkItems?: number },
): PageTextCache {
  return new PageTextCache(pdfium, textPage, charBoxPtr, options);
}
