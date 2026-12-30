export type TextDiffKind = "equal" | "insert" | "delete";
export type TextDiffUnit = "line" | "word" | "grapheme";

export interface TextDiffOptions {
  /** Use the default line/word selection or explicitly compare Unicode grapheme clusters. */
  granularity?: "auto" | "grapheme";
}

export interface TextDiffOp {
  kind: TextDiffKind;
  value: string;
}

export interface PageTextDiffResult {
  pageIndex: number;
  unit?: TextDiffUnit;
  ops: TextDiffOp[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  changeRatio: number;
}

export interface VisualDiffOptions {
  /** Per-channel threshold (0-255) above which a pixel counts as changed. Defaults to 16 when omitted or nonfinite. */
  threshold?: number;
}

export interface VisualDiffResult {
  width: number;
  height: number;
  changedPixels: number;
  totalPixels: number;
  changeRatio: number;
  heatmap: Uint8ClampedArray;
}

import {
  diffRgbaBuffersWithFallback,
  diffTextLinesWithFallback,
} from "./adapters/binary-wasm-helpers.js";
import { computeLcsOps } from "./document-diff-lcs.js";
import {
  assertDiffPixelLimit,
  assertDiffTokenLimit,
  hasDiffLineBreak,
  MAX_DIFF_PIXELS,
  MAX_DIFF_TOKENS,
  normalizeVisualDiffThreshold,
  splitDiffLines,
} from "./document-diff-limits.js";
import { graphemes } from "./graphemes.js";
import type { TrustedTypesPolicyLike } from "./trusted-scripts.js";
import { diffRgbaBuffersOffThread } from "./worker/office-worker-client.js";

export { MAX_DIFF_PIXELS, MAX_DIFF_TOKENS };

const DIFF_WORKER_PIXEL_THRESHOLD = 262_144;

function splitDiffUnits(
  beforeText: string,
  afterText: string,
): { unit: "line" | "word"; before: string[]; after: string[] } {
  const useLineMode = hasDiffLineBreak(beforeText) || hasDiffLineBreak(afterText);
  if (useLineMode) {
    return {
      unit: "line",
      before: splitDiffLines(beforeText),
      after: splitDiffLines(afterText),
    };
  }
  return {
    unit: "word",
    before: beforeText.split(/(\s+)/).filter((part) => part.length > 0),
    after: afterText.split(/(\s+)/).filter((part) => part.length > 0),
  };
}

function collectDiffGraphemes(text: string): string[] {
  const tokens: string[] = [];
  for (const token of graphemes(text)) {
    assertDiffTokenLimit(tokens.length + 1, 0);
    tokens.push(token);
  }
  return tokens;
}

function diffTokens(
  before: string[],
  after: string[],
  pageIndex: number,
  unit: TextDiffUnit,
): PageTextDiffResult {
  const ops = computeLcsOps(before, after);
  let addedCount = 0;
  let removedCount = 0;
  let unchangedCount = 0;
  for (const op of ops) {
    if (op.kind === "insert") addedCount += 1;
    else if (op.kind === "delete") removedCount += 1;
    else unchangedCount += 1;
  }
  const total = addedCount + removedCount + unchangedCount;
  return {
    pageIndex,
    unit,
    ops,
    addedCount,
    removedCount,
    unchangedCount,
    changeRatio: total === 0 ? 0 : (addedCount + removedCount) / total,
  };
}

export function diffPageTexts(
  beforeText: string,
  afterText: string,
  pageIndex = 0,
  options: TextDiffOptions = {},
): PageTextDiffResult {
  if (options.granularity === "grapheme") {
    const before = collectDiffGraphemes(beforeText);
    const after = collectDiffGraphemes(afterText);
    return diffTokens(before, after, pageIndex, "grapheme");
  }
  return diffTextLinesWithFallback(beforeText, afterText, pageIndex, () => {
    const { unit, before, after } = splitDiffUnits(beforeText, afterText);
    if (unit === "word") {
      assertDiffTokenLimit(before.length, after.length);
    }
    return diffTokens(before, after, pageIndex, unit);
  });
}

function isPixelChanged(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  idx: number,
  threshold: number,
): boolean {
  const dr = Math.abs((before[idx] ?? 0) - (after[idx] ?? 0));
  const dg = Math.abs((before[idx + 1] ?? 0) - (after[idx + 1] ?? 0));
  const db = Math.abs((before[idx + 2] ?? 0) - (after[idx + 2] ?? 0));
  const da = Math.abs((before[idx + 3] ?? 0) - (after[idx + 3] ?? 0));
  return Math.max(dr, dg, db, da) > threshold;
}

export function diffRgbaBuffers(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: VisualDiffOptions = {},
): VisualDiffResult {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const totalPixels = assertDiffPixelLimit(safeW, safeH);
  const threshold = normalizeVisualDiffThreshold(options.threshold);
  return diffRgbaBuffersWithFallback(before, after, safeW, safeH, threshold, () => {
    const heatmap = new Uint8ClampedArray(totalPixels * 4);
    let changedPixels = 0;

    for (let p = 0; p < totalPixels; p++) {
      const idx = p * 4;
      if (isPixelChanged(before, after, idx, threshold)) {
        changedPixels += 1;
        heatmap[idx] = 220;
        heatmap[idx + 1] = 38;
        heatmap[idx + 2] = 38;
        heatmap[idx + 3] = 220;
      } else {
        const r = after[idx] ?? 255;
        const g = after[idx + 1] ?? 255;
        const b = after[idx + 2] ?? 255;
        const lum = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
        const muted = Math.round(lum + (255 - lum) * 0.55);
        heatmap[idx] = muted;
        heatmap[idx + 1] = muted;
        heatmap[idx + 2] = muted;
        heatmap[idx + 3] = 255;
      }
    }

    return {
      width: safeW,
      height: safeH,
      changedPixels,
      totalPixels,
      changeRatio: totalPixels === 0 ? 0 : changedPixels / totalPixels,
      heatmap,
    };
  });
}

export interface TextDiffSummary {
  unit: TextDiffUnit;
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  changeRatio: number;
}

export interface VisualDiffSummary {
  changedPixels: number;
  totalPixels: number;
  changeRatio: number;
}

/** Returns numeric statistics only from a text diff (no raw text or ops array, #941). */
export function summarizeTextDiff(result: PageTextDiffResult): TextDiffSummary {
  return {
    unit: result.unit ?? "line",
    addedCount: result.addedCount,
    removedCount: result.removedCount,
    unchangedCount: result.unchangedCount,
    changeRatio: result.changeRatio,
  };
}

/** Returns numeric statistics only from a visual diff (no images or heatmap buffer, #941). */
export function summarizeVisualDiff(result: VisualDiffResult): VisualDiffSummary {
  return {
    changedPixels: result.changedPixels,
    totalPixels: result.totalPixels,
    changeRatio: result.changeRatio,
  };
}

/**
 * Offloads large RGBA visual diff heatmap calculations (`>= 262,144` pixels)
 * to the Office Web Worker when available (#412).
 */
export async function diffRgbaBuffersAsync(
  before: Uint8ClampedArray | Uint8Array,
  after: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: VisualDiffOptions & { trustedTypesPolicy?: TrustedTypesPolicyLike } = {},
): Promise<VisualDiffResult> {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const settings = { ...options, threshold: normalizeVisualDiffThreshold(options.threshold) };
  if (assertDiffPixelLimit(safeW, safeH) >= DIFF_WORKER_PIXEL_THRESHOLD) {
    return diffRgbaBuffersOffThread(before, after, safeW, safeH, settings);
  }
  return diffRgbaBuffers(before, after, safeW, safeH, settings);
}
