export type TextDiffKind = "equal" | "insert" | "delete";

export interface TextDiffOp {
  kind: TextDiffKind;
  value: string;
}

export interface PageTextDiffResult {
  pageIndex: number;
  ops: TextDiffOp[];
  addedCount: number;
  removedCount: number;
  unchangedCount: number;
  changeRatio: number;
}

export interface VisualDiffOptions {
  /** Per-channel threshold (0-255) above which a pixel counts as changed. Default: 16. */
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

const MAX_LCS_CELLS = 250_000;

function splitDiffUnits(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized) return [];
  const lines = normalized.split("\n");
  return lines.length > 1 ? lines : normalized.split(/(\s+)/).filter((part) => part.length > 0);
}

function buildSimpleLineDiff(before: string[], after: string[]): TextDiffOp[] {
  const ops: TextDiffOp[] = [];
  const maxLen = Math.max(before.length, after.length);
  for (let i = 0; i < maxLen; i++) {
    const a = before[i];
    const b = after[i];
    if (a === b && a !== undefined) {
      ops.push({ kind: "equal", value: a });
    } else {
      if (a !== undefined) ops.push({ kind: "delete", value: a });
      if (b !== undefined) ops.push({ kind: "insert", value: b });
    }
  }
  return ops;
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
  if (before.length * after.length > MAX_LCS_CELLS) {
    return buildSimpleLineDiff(before, after);
  }
  return backtrackLcs(before, after, buildLcsTable(before, after));
}

export function diffPageTexts(
  beforeText: string,
  afterText: string,
  pageIndex = 0,
): PageTextDiffResult {
  const before = splitDiffUnits(beforeText);
  const after = splitDiffUnits(afterText);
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
    ops,
    addedCount,
    removedCount,
    unchangedCount,
    changeRatio: total === 0 ? 0 : (addedCount + removedCount) / total,
  };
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
  const totalPixels = safeW * safeH;
  const threshold = Math.max(0, Math.min(255, Math.floor(options.threshold ?? 16)));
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
}
