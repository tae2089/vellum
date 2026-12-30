export type TextDiffKind = "equal" | "insert" | "delete";

export interface TextDiffOp {
  kind: TextDiffKind;
  value: string;
}

export interface PageTextDiffResult {
  pageIndex: number;
  unit?: "line" | "word";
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
import {
  assertDiffPixelLimit,
  assertDiffTokenLimit,
  countDiffLines,
  MAX_DIFF_PIXELS,
  MAX_DIFF_TOKENS,
  normalizeVisualDiffThreshold,
} from "./document-diff-limits.js";
import type { TrustedTypesPolicyLike } from "./trusted-scripts.js";
import { diffRgbaBuffersOffThread } from "./worker/office-worker-client.js";

export { MAX_DIFF_PIXELS, MAX_DIFF_TOKENS };

const MAX_LCS_CELLS = 250_000;
const DIFF_WORKER_PIXEL_THRESHOLD = 262_144;

function splitDiffUnits(
  beforeText: string,
  afterText: string,
): { unit: "line" | "word"; before: string[]; after: string[] } {
  const normBefore = beforeText.replace(/\r\n/g, "\n");
  const normAfter = afterText.replace(/\r\n/g, "\n");
  const useLineMode = normBefore.includes("\n") || normAfter.includes("\n");
  if (useLineMode) {
    return {
      unit: "line",
      before: normBefore ? normBefore.split("\n") : [],
      after: normAfter ? normAfter.split("\n") : [],
    };
  }
  return {
    unit: "word",
    before: normBefore ? normBefore.split(/(\s+)/).filter((part) => part.length > 0) : [],
    after: normAfter ? normAfter.split(/(\s+)/).filter((part) => part.length > 0) : [],
  };
}

function lcsRow(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  reverse: boolean,
): Uint32Array {
  const m = aEnd - aStart;
  const n = bEnd - bStart;
  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);
  for (let i = 1; i <= m; i++) {
    const aItem = a[reverse ? aEnd - i : aStart + i - 1];
    for (let j = 1; j <= n; j++) {
      const bItem = b[reverse ? bEnd - j : bStart + j - 1];
      curr[j] = aItem === bItem ? (prev[j - 1] ?? 0) + 1 : Math.max(prev[j] ?? 0, curr[j - 1] ?? 0);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return prev;
}

function hirschbergSingleRow(
  token: string,
  b: string[],
  bStart: number,
  bEnd: number,
  out: TextDiffOp[],
): void {
  let matchIdx = -1;
  for (let j = bStart; j < bEnd; j++) {
    if (b[j] === token) {
      matchIdx = j;
      break;
    }
  }
  if (matchIdx === -1) {
    out.push({ kind: "delete", value: token });
    for (let j = bStart; j < bEnd; j++) out.push({ kind: "insert", value: b[j] ?? "" });
    return;
  }
  for (let j = bStart; j < matchIdx; j++) out.push({ kind: "insert", value: b[j] ?? "" });
  out.push({ kind: "equal", value: token });
  for (let j = matchIdx + 1; j < bEnd; j++) out.push({ kind: "insert", value: b[j] ?? "" });
}

function hirschbergLcsRange(
  a: string[],
  aStart: number,
  aEnd: number,
  b: string[],
  bStart: number,
  bEnd: number,
  out: TextDiffOp[],
): void {
  const m = aEnd - aStart;
  const n = bEnd - bStart;
  if (m === 0) {
    for (let j = bStart; j < bEnd; j++) out.push({ kind: "insert", value: b[j] ?? "" });
    return;
  }
  if (n === 0) {
    for (let i = aStart; i < aEnd; i++) out.push({ kind: "delete", value: a[i] ?? "" });
    return;
  }
  if (m === 1) {
    hirschbergSingleRow(a[aStart] ?? "", b, bStart, bEnd, out);
    return;
  }

  const mid = aStart + (m >> 1);
  const top = lcsRow(a, aStart, mid, b, bStart, bEnd, false);
  const bot = lcsRow(a, mid, aEnd, b, bStart, bEnd, true);

  let splitJ = bStart;
  let bestScore = -1;
  for (let j = 0; j <= n; j++) {
    const score = (top[j] ?? 0) + (bot[n - j] ?? 0);
    if (score > bestScore) {
      bestScore = score;
      splitJ = bStart + j;
    }
  }

  hirschbergLcsRange(a, aStart, mid, b, bStart, splitJ, out);
  hirschbergLcsRange(a, mid, aEnd, b, splitJ, bEnd, out);
}

function hirschbergLcs(a: string[], b: string[]): TextDiffOp[] {
  const out: TextDiffOp[] = [];
  hirschbergLcsRange(a, 0, a.length, b, 0, b.length, out);
  return out;
}

function buildLcsTable(before: string[], after: string[]): Uint32Array {
  const m = before.length;
  const n = after.length;
  const cols = n + 1;
  const dp = new Uint32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (before[i] === after[j]) {
        dp[i * cols + j] = (dp[(i + 1) * cols + (j + 1)] ?? 0) + 1;
      } else {
        dp[i * cols + j] = Math.max(dp[(i + 1) * cols + j] ?? 0, dp[i * cols + (j + 1)] ?? 0);
      }
    }
  }
  return dp;
}

function backtrackLcs(before: string[], after: string[], dp: Uint32Array): TextDiffOp[] {
  const m = before.length;
  const n = after.length;
  const cols = n + 1;
  const ops: TextDiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (before[i] === after[j]) {
      ops.push({ kind: "equal", value: before[i++] ?? "" });
      j += 1;
    } else if ((dp[(i + 1) * cols + j] ?? 0) >= (dp[i * cols + (j + 1)] ?? 0)) {
      ops.push({ kind: "delete", value: before[i++] ?? "" });
    } else {
      ops.push({ kind: "insert", value: after[j++] ?? "" });
    }
  }
  while (i < m) ops.push({ kind: "delete", value: before[i++] ?? "" });
  while (j < n) ops.push({ kind: "insert", value: after[j++] ?? "" });
  return ops;
}

function computeLcsOps(before: string[], after: string[]): TextDiffOp[] {
  let prefix = 0;
  const minLen = Math.min(before.length, after.length);
  while (prefix < minLen && before[prefix] === after[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midBefore = before.slice(prefix, before.length - suffix);
  const midAfter = after.slice(prefix, after.length - suffix);
  let midOps: TextDiffOp[];
  if (midBefore.length === 0) {
    midOps = midAfter.map((v) => ({ kind: "insert", value: v }));
  } else if (midAfter.length === 0) {
    midOps = midBefore.map((v) => ({ kind: "delete", value: v }));
  } else if (midBefore.length * midAfter.length <= MAX_LCS_CELLS) {
    midOps = backtrackLcs(midBefore, midAfter, buildLcsTable(midBefore, midAfter));
  } else {
    midOps = hirschbergLcs(midBefore, midAfter);
  }

  const ops: TextDiffOp[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ kind: "equal", value: before[i] ?? "" });
  for (const op of midOps) ops.push(op);
  for (let i = before.length - suffix; i < before.length; i++) {
    ops.push({ kind: "equal", value: before[i] ?? "" });
  }
  return ops;
}

export function diffPageTexts(
  beforeText: string,
  afterText: string,
  pageIndex = 0,
): PageTextDiffResult {
  if (beforeText.includes("\n") || afterText.includes("\n")) {
    assertDiffTokenLimit(countDiffLines(beforeText), countDiffLines(afterText));
  }
  return diffTextLinesWithFallback(beforeText, afterText, pageIndex, () => {
    const { unit, before, after } = splitDiffUnits(beforeText, afterText);
    if (unit === "word") {
      assertDiffTokenLimit(before.length, after.length);
    }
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
  unit: "line" | "word";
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
