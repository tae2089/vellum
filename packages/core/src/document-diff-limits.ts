import { VellumError } from "./errors.js";

/** Maximum pixel count shared by WASM and TS visual diff paths (matches Rust `MAX_DIFF_PIXELS`). */
export const MAX_DIFF_PIXELS = 32_000_000;

/** Maximum token/line count per side shared by WASM and TS text diff paths (matches Rust `MAX_DIFF_TOKENS`). */
export const MAX_DIFF_TOKENS = 20_000;

export function hasDiffLineBreak(text: string): boolean {
  return /[\r\n]/.test(text);
}

export function normalizeDiffLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Splits normalized lines with Rust `str::lines()` trailing-terminator semantics. */
export function splitDiffLines(text: string): string[] {
  const lines = normalizeDiffLineEndings(text).split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function countDiffLines(text: string): number {
  return splitDiffLines(text).length;
}

/** Validates pixel dimensions against `MAX_DIFF_PIXELS`, throwing `VellumError` without fallback. */
export function assertDiffPixelLimit(width: number, height: number): number {
  const safeW = Math.max(0, Math.floor(width));
  const safeH = Math.max(0, Math.floor(height));
  const totalPixels = safeW * safeH;
  if (
    !Number.isSafeInteger(totalPixels) ||
    !Number.isSafeInteger(totalPixels * 4) ||
    totalPixels > MAX_DIFF_PIXELS
  ) {
    throw new VellumError(
      "OFFICE_FALLBACK_LIMIT",
      `Visual diff pixel count (${totalPixels}) exceeds limit (${MAX_DIFF_PIXELS}).`,
      { details: { kind: "pixels", limit: MAX_DIFF_PIXELS, actual: totalPixels } },
    );
  }
  return totalPixels;
}

/** Requires exactly four bytes per compared pixel on both sides. */
export function assertDiffRgbaLength(
  width: number,
  height: number,
  before: number,
  after: number,
): void {
  const expected = assertDiffPixelLimit(width, height) * 4;
  if (before !== expected || after !== expected) {
    throw new VellumError(
      "RENDER_FAILED",
      `Visual comparison requires ${expected} RGBA bytes per image (received ${before} and ${after}).`,
      { details: { expected, before, after } },
    );
  }
}

/** Validates per-side line/token counts against `MAX_DIFF_TOKENS`, throwing `VellumError` without fallback. */
export function assertDiffTokenLimit(beforeCount: number, afterCount: number): void {
  const maxCount = Math.max(beforeCount, afterCount);
  if (maxCount > MAX_DIFF_TOKENS) {
    throw new VellumError(
      "OFFICE_FALLBACK_LIMIT",
      `Text diff token count (${maxCount}) exceeds limit (${MAX_DIFF_TOKENS}).`,
      { details: { kind: "tokens", limit: MAX_DIFF_TOKENS, actual: maxCount } },
    );
  }
}

export function normalizeVisualDiffThreshold(threshold: number | undefined): number {
  if (threshold === undefined || !Number.isFinite(threshold)) return 16;
  return Math.max(0, Math.min(255, Math.floor(threshold)));
}
