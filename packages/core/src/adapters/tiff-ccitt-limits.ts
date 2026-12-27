import { VellumError } from "../errors.js";

/** Maximum Huffman/mode symbols decoded per CCITT row: `width * 4 + 64` (parity with Rust). */
export const MAX_CCITT_ROW_STEP_FACTOR = 4;
export const MAX_CCITT_ROW_STEP_OVERHEAD = 64;
/** Maximum makeup codes permitted within a single CCITT run: `floor(width / 64) + 4`. */
export const MAX_CCITT_MAKEUP_DIVISOR = 64;
export const MAX_CCITT_MAKEUP_OVERHEAD = 4;
/** Maximum bits scanned while seeking a Group 3 EOL marker per row: `width * 16 + 256`. */
export const MAX_CCITT_EOL_BITS_FACTOR = 16;
export const MAX_CCITT_EOL_BITS_OVERHEAD = 256;
/** Maximum decoded output size for a single CCITT strip/image (128 MiB). */
export const MAX_CCITT_OUTPUT_BYTES = 128 * 1024 * 1024;

export function maxCcittRowSteps(width: number): number {
  if (!Number.isSafeInteger(width) || width <= 0) return MAX_CCITT_ROW_STEP_OVERHEAD;
  const maxWidth = Math.floor(
    (Number.MAX_SAFE_INTEGER - MAX_CCITT_ROW_STEP_OVERHEAD) / MAX_CCITT_ROW_STEP_FACTOR,
  );
  if (width > maxWidth) return Number.MAX_SAFE_INTEGER;
  return width * MAX_CCITT_ROW_STEP_FACTOR + MAX_CCITT_ROW_STEP_OVERHEAD;
}

export function maxCcittRunMakeups(width: number): number {
  if (!Number.isSafeInteger(width) || width <= 0) return MAX_CCITT_MAKEUP_OVERHEAD;
  return Math.floor(width / MAX_CCITT_MAKEUP_DIVISOR) + MAX_CCITT_MAKEUP_OVERHEAD;
}

export function maxCcittEolBits(width: number): number {
  if (!Number.isSafeInteger(width) || width <= 0) return MAX_CCITT_EOL_BITS_OVERHEAD;
  const maxWidth = Math.floor(
    (Number.MAX_SAFE_INTEGER - MAX_CCITT_EOL_BITS_OVERHEAD) / MAX_CCITT_EOL_BITS_FACTOR,
  );
  if (width > maxWidth) return Number.MAX_SAFE_INTEGER;
  return width * MAX_CCITT_EOL_BITS_FACTOR + MAX_CCITT_EOL_BITS_OVERHEAD;
}

export interface CcittDecodeStats {
  rowsDecoded: number;
  rowSteps: number;
  bitsRead: number;
  refScans: number;
  eolBits: number;
  pixelsFilled: number;
  maxRowStepsUsed: number;
}

export interface CcittDecodeResult {
  data: Uint8Array;
  stats: CcittDecodeStats;
}

export function createCcittStats(): CcittDecodeStats {
  return {
    rowsDecoded: 0,
    rowSteps: 0,
    bitsRead: 0,
    refScans: 0,
    eolBits: 0,
    pixelsFilled: 0,
    maxRowStepsUsed: 0,
  };
}

export interface RowBudget {
  maxSteps: number;
  maxRunMakeups: number;
  maxEolBits: number;
  usedSteps: number;
}

export function createRowBudget(width: number): RowBudget {
  return {
    maxSteps: maxCcittRowSteps(width),
    maxRunMakeups: maxCcittRunMakeups(width),
    maxEolBits: maxCcittEolBits(width),
    usedSteps: 0,
  };
}

export function consumeRowStep(budget: RowBudget, stats: CcittDecodeStats): void {
  if (budget.usedSteps >= budget.maxSteps) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "CCITT fax row work limit exceeded.");
  }
  budget.usedSteps += 1;
  stats.rowSteps += 1;
  if (budget.usedSteps > stats.maxRowStepsUsed) stats.maxRowStepsUsed = budget.usedSteps;
}

export interface RefRunCache {
  s0: number;
  e0: number;
  s1: number;
  e1: number;
}

export function createRefRunCache(): RefRunCache {
  return { s0: 0, e0: 0, s1: 0, e1: 0 };
}

export function findNextChangeCached(
  refLine: Uint8Array,
  cache: RefRunCache,
  start: number,
  width: number,
  targetColor: number,
  stats: CcittDecodeStats,
): number {
  if (start >= width || refLine[start] !== targetColor) return Math.min(start, width);
  const isWhite = (targetColor & 1) === 0;
  const cachedStart = isWhite ? cache.s0 : cache.s1;
  const cachedEnd = isWhite ? cache.e0 : cache.e1;
  if (start >= cachedStart && start < cachedEnd) return cachedEnd;
  let idx = start;
  while (idx < width && refLine[idx] === targetColor) {
    if (idx === cachedStart && cachedEnd > cachedStart) {
      idx = cachedEnd;
      break;
    }
    idx += 1;
    stats.refScans += 1;
  }
  if (isWhite) {
    cache.s0 = start;
    cache.e0 = idx;
  } else {
    cache.s1 = start;
    cache.e1 = idx;
  }
  return idx;
}

export function validateCcittDimensions(
  width: number,
  height: number,
): { rowBytes: number; outLen: number } {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid CCITT fax dimensions.");
  }
  const rowBytes = Math.ceil(width / 8);
  if (height > Math.floor(MAX_CCITT_OUTPUT_BYTES / rowBytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "CCITT fax output size exceeds limit.");
  }
  return { rowBytes, outLen: rowBytes * height };
}
