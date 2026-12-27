import { VellumError } from "../errors.js";
import { decodeTiffCcittWithWasm } from "../worker/compute-wasm-bridge.js";
import {
  type CcittDecodeResult,
  type CcittDecodeStats,
  consumeRowStep,
  createCcittStats,
  createRefRunCache,
  createRowBudget,
  findNextChangeCached,
  type RefRunCache,
  type RowBudget,
  validateCcittDimensions,
} from "./tiff-ccitt-limits.js";
import {
  BLACK_TRIE,
  MODE_TRIE,
  type TrieNode,
  VERTICAL_DELTAS,
  WHITE_TRIE,
} from "./tiff-ccitt-tables.js";

export {
  type CcittDecodeResult,
  type CcittDecodeStats,
  MAX_CCITT_EOL_BITS_FACTOR,
  MAX_CCITT_EOL_BITS_OVERHEAD,
  MAX_CCITT_MAKEUP_DIVISOR,
  MAX_CCITT_MAKEUP_OVERHEAD,
  MAX_CCITT_OUTPUT_BYTES,
  MAX_CCITT_ROW_STEP_FACTOR,
  MAX_CCITT_ROW_STEP_OVERHEAD,
  maxCcittEolBits,
  maxCcittRowSteps,
  maxCcittRunMakeups,
} from "./tiff-ccitt-limits.js";

interface BitReader {
  src: Uint8Array;
  pos: number;
  end: number;
}

function createBitReader(src: Uint8Array): BitReader {
  const maxBytes = Math.floor(Number.MAX_SAFE_INTEGER / 8);
  const end = src.byteLength > maxBytes ? Number.MAX_SAFE_INTEGER : src.byteLength * 8;
  return { src, pos: 0, end };
}

function readBit(r: BitReader, stats: CcittDecodeStats): number {
  if (r.pos >= r.end) return -1;
  const b = r.src[r.pos >> 3] ?? 0;
  const bit = (b >> (7 - (r.pos & 7))) & 1;
  r.pos += 1;
  stats.bitsRead += 1;
  return bit;
}

function decodeTrie(
  r: BitReader,
  root: TrieNode,
  budget: RowBudget,
  stats: CcittDecodeStats,
): number {
  consumeRowStep(budget, stats);
  let node: TrieNode | undefined = root;
  while (node) {
    const bit = readBit(r, stats);
    if (bit < 0) return -1;
    node = bit === 0 ? node.z : node.o;
    if (!node) throw new VellumError("DOCUMENT_OPEN_FAILED", "Corrupt CCITT fax bitstream.");
    if (node.val !== null) return node.val;
  }
  return -1;
}

function readRunLength(
  r: BitReader,
  isWhite: boolean,
  remaining: number,
  budget: RowBudget,
  stats: CcittDecodeStats,
): number {
  const trie = isWhite ? WHITE_TRIE : BLACK_TRIE;
  let total = 0;
  let makeups = 0;
  while (true) {
    const v = decodeTrie(r, trie, budget, stats);
    if (v < 0) return v;
    total = total >= remaining - v ? remaining : total + v;
    if (v < 64) return total;
    makeups += 1;
    if (makeups > budget.maxRunMakeups) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "CCITT fax run makeup limit exceeded.");
    }
  }
}

function packPixelsToBilevel(
  line: Uint8Array,
  width: number,
  out: Uint8Array,
  rowOff: number,
): void {
  for (let x = 0; x < width; x++) {
    if (line[x]) out[rowOff + (x >> 3)] = (out[rowOff + (x >> 3)] ?? 0) | (1 << (7 - (x & 7)));
  }
}

function decodeG3Line(
  r: BitReader,
  cur: Uint8Array,
  width: number,
  budget: RowBudget,
  stats: CcittDecodeStats,
): void {
  cur.fill(0);
  let x = 0;
  let isWhite = true;
  while (x < width) {
    const run = readRunLength(r, isWhite, width - x, budget, stats);
    if (run < 0) break;
    const end = Math.min(width, x + run);
    if (!isWhite && end > x) {
      cur.fill(1, x, end);
      stats.pixelsFilled += end - x;
    }
    x = end;
    isWhite = !isWhite;
  }
}

function seekG3Eol(r: BitReader, maxBits: number, stats: CcittDecodeStats): void {
  let zeros = 0;
  let scanned = 0;
  while (r.pos < r.end) {
    if (scanned >= maxBits) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", "CCITT fax EOL search limit exceeded.");
    }
    const bit = readBit(r, stats);
    scanned += 1;
    stats.eolBits += 1;
    if (bit === 0) zeros += 1;
    else if (bit === 1 && zeros >= 11) break;
    else zeros = 0;
  }
}

function findB1(
  ref: Uint8Array,
  cache: RefRunCache,
  a0: number,
  color: number,
  width: number,
  stats: CcittDecodeStats,
): number {
  if (a0 < 0 && ref[0] === 1 && color === 0) return 0;
  const startX = Math.max(0, a0);
  const start =
    a0 >= 0 && startX < width && ref[startX] !== color
      ? findNextChangeCached(ref, cache, startX, width, 1 - color, stats)
      : startX;
  return findNextChangeCached(ref, cache, start, width, color, stats);
}

function decodeG4Horizontal(
  r: BitReader,
  cur: Uint8Array,
  startX: number,
  color: number,
  width: number,
  budget: RowBudget,
  stats: CcittDecodeStats,
): number {
  const run1 = Math.max(0, readRunLength(r, color === 0, width - startX, budget, stats));
  const end1 = Math.min(width, startX + run1);
  if (color === 1 && end1 > startX) {
    cur.fill(1, startX, end1);
    stats.pixelsFilled += end1 - startX;
  }
  const run2 = Math.max(0, readRunLength(r, color !== 0, width - end1, budget, stats));
  const end2 = Math.min(width, end1 + run2);
  if (color === 0 && end2 > end1) {
    cur.fill(1, end1, end2);
    stats.pixelsFilled += end2 - end1;
  }
  return end2;
}

function decodeG4Row(
  r: BitReader,
  ref: Uint8Array,
  cur: Uint8Array,
  width: number,
  budget: RowBudget,
  stats: CcittDecodeStats,
): void {
  cur.fill(0);
  const cache = createRefRunCache();
  let a0 = -1;
  let color = 0;
  while (a0 < width && r.pos < r.end) {
    const mode = decodeTrie(r, MODE_TRIE, budget, stats);
    if (mode === -1) break;
    const startX = Math.max(a0, 0);
    const b1 = findB1(ref, cache, a0, color, width, stats);
    if (mode === 0) {
      const b2 = Math.min(width, findNextChangeCached(ref, cache, b1, width, 1 - color, stats));
      if (color === 1 && b2 > startX) {
        cur.fill(1, startX, b2);
        stats.pixelsFilled += b2 - startX;
      }
      a0 = b2;
    } else if (mode === 1) {
      a0 = decodeG4Horizontal(r, cur, startX, color, width, budget, stats);
    } else {
      const a1 = Math.max(startX, Math.min(width, b1 + (VERTICAL_DELTAS[mode] ?? 0)));
      if (color === 1 && a1 > startX) {
        cur.fill(1, startX, a1);
        stats.pixelsFilled += a1 - startX;
      }
      a0 = a1;
      color = 1 - color;
    }
  }
}

const BIT_REVERSE_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let v = i;
  let rev = 0;
  for (let b = 0; b < 8; b++) {
    rev = (rev << 1) | (v & 1);
    v >>= 1;
  }
  BIT_REVERSE_TABLE[i] = rev;
}

/** Reverses bit ordering of every byte when TIFF `FillOrder = 2` (LSB-to-MSB) (#829). */
export function reverseBitOrderBytes(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.byteLength);
  for (let i = 0; i < src.byteLength; i++) out[i] = BIT_REVERSE_TABLE[src[i] ?? 0] ?? 0;
  return out;
}

/** Decodes CCITT Group 3 1D/2D and returns both packed 1-bpp bytes and deterministic work counters (#1557). */
export function decodeCcittGroup3WithStats(
  src: Uint8Array,
  width: number,
  height: number,
  hasEol: boolean,
  is2d = false,
): CcittDecodeResult {
  const { rowBytes, outLen } = validateCcittDimensions(width, height);
  const out = new Uint8Array(outLen);
  const r = createBitReader(src);
  let ref = new Uint8Array(width);
  let cur = new Uint8Array(width);
  const budget = createRowBudget(width);
  const stats = createCcittStats();
  for (let y = 0; y < height; y++) {
    budget.usedSteps = 0;
    if (hasEol) seekG3Eol(r, budget.maxEolBits, stats);
    else if ((r.pos & 7) !== 0) r.pos += 8 - (r.pos & 7);
    const is1dRow = !is2d || readBit(r, stats) === 1;
    if (is1dRow) decodeG3Line(r, cur, width, budget, stats);
    else decodeG4Row(r, ref, cur, width, budget, stats);
    packPixelsToBilevel(cur, width, out, y * rowBytes);
    const tmp = ref;
    ref = cur;
    cur = tmp;
    stats.rowsDecoded += 1;
  }
  return { data: out, stats };
}

/** Decodes CCITT Group 3 1D/2D (compression 2 = byte-aligned no-EOL, 3 = T.4 with optional 2D tag bit) (#829). */
export function decodeCcittGroup3(
  src: Uint8Array,
  width: number,
  height: number,
  hasEol: boolean,
  is2d = false,
): Uint8Array {
  validateCcittDimensions(width, height);
  if (width >= Math.ceil((32 * 1024) / height)) {
    const flags = (hasEol ? 2 : 0) | (is2d ? 4 : 0);
    try {
      const wasmOut = decodeTiffCcittWithWasm(src, width, height, flags, 1);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to pure-TS Group 3 decoder below.
    }
  }
  return decodeCcittGroup3WithStats(src, width, height, hasEol, is2d).data;
}

/** Decodes CCITT Group 4 2D MMR and returns both packed 1-bpp bytes and deterministic work counters (#1557). */
export function decodeCcittGroup4WithStats(
  src: Uint8Array,
  width: number,
  height: number,
): CcittDecodeResult {
  const { rowBytes, outLen } = validateCcittDimensions(width, height);
  const out = new Uint8Array(outLen);
  const r = createBitReader(src);
  let ref = new Uint8Array(width);
  let cur = new Uint8Array(width);
  const budget = createRowBudget(width);
  const stats = createCcittStats();
  for (let y = 0; y < height; y++) {
    budget.usedSteps = 0;
    decodeG4Row(r, ref, cur, width, budget, stats);
    packPixelsToBilevel(cur, width, out, y * rowBytes);
    const tmp = ref;
    ref = cur;
    cur = tmp;
    stats.rowsDecoded += 1;
  }
  return { data: out, stats };
}

/** Decodes CCITT Group 4 2D MMR (compression 4) into packed 1-bit bilevel bytes (0=white, 1=black). */
export function decodeCcittGroup4(src: Uint8Array, width: number, height: number): Uint8Array {
  validateCcittDimensions(width, height);
  if (width >= Math.ceil((32 * 1024) / height)) {
    try {
      const wasmOut = decodeTiffCcittWithWasm(src, width, height, 1, 1);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to pure-TS Group 4 decoder below.
    }
  }
  return decodeCcittGroup4WithStats(src, width, height).data;
}
