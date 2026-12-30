import type { TextDiffOp } from "./document-diff.js";

const MAX_LCS_CELLS = 250_000;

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

export function computeLcsOps(before: string[], after: string[]): TextDiffOp[] {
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
