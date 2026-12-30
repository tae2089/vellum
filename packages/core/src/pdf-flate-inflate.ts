// Pure-TS synchronous RFC 1950/1951 zlib/Deflate decoder (stored, fixed, and dynamic Huffman).
// Supports DecompressionStream-free execution in Node, browsers, and Dedicated Web Workers.
import { adler32 } from "./pdf-flate.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "./worker/binary-wasm-bridge.js";
import { inflateZlibWithWasm } from "./worker/binary-wasm-extra.js";

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
  163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  maxBits: number;
  // Packed lookup: (symbol << 5) | bitLength, 0 = invalid
  table: Int32Array;
}

class BitReader {
  pos: number;
  bitBuf = 0;
  bitCount = 0;
  constructor(
    readonly data: Uint8Array,
    start: number,
  ) {
    this.pos = start;
  }
  ensure(n: number): boolean {
    while (this.bitCount < n && this.pos < this.data.length) {
      this.bitBuf |= (this.data[this.pos++] ?? 0) << this.bitCount;
      this.bitCount += 8;
    }
    return this.bitCount >= n;
  }
  read(n: number): number {
    if (n === 0) return 0;
    if (!this.ensure(n)) return -1;
    const val = this.bitBuf & ((1 << n) - 1);
    this.bitBuf >>>= n;
    this.bitCount -= n;
    return val;
  }
  alignByte(): void {
    const drop = this.bitCount & 7;
    if (drop > 0) {
      this.bitBuf >>>= drop;
      this.bitCount -= drop;
    }
  }
}

function reverseBits(c: number, len: number): number {
  let rev = 0;
  for (let i = 0; i < len; i++) rev = (rev << 1) | ((c >> i) & 1);
  return rev;
}

function buildHuffman(lengths: readonly number[]): HuffmanTable | null {
  let maxBits = 0;
  const counts = new Int32Array(16);
  for (const l of lengths) {
    if (l > 15) return null;
    if (l > 0) counts[l] = (counts[l] ?? 0) + 1;
    if (l > maxBits) maxBits = l;
  }
  if (maxBits === 0) return { maxBits: 1, table: new Int32Array(2) };
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= maxBits; bits++) {
    code = (code + (counts[bits - 1] ?? 0)) << 1;
    nextCode[bits] = code;
  }
  const size = 1 << maxBits;
  const table = new Int32Array(size);
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym] ?? 0;
    if (len === 0) continue;
    const c = nextCode[len] ?? 0;
    nextCode[len] = c + 1;
    const entry = (sym << 5) | len;
    const step = 1 << len;
    for (let idx = reverseBits(c, len); idx < size; idx += step) table[idx] = entry;
  }
  return { maxBits, table };
}

function decodeSym(br: BitReader, huff: HuffmanTable): number {
  br.ensure(huff.maxBits);
  if (br.bitCount === 0) return -1;
  const mask = (1 << huff.maxBits) - 1;
  const entry = huff.table[br.bitBuf & mask] ?? 0;
  if (entry === 0) return -1;
  const len = entry & 31;
  if (len > br.bitCount) return -1;
  br.bitBuf >>>= len;
  br.bitCount -= len;
  return entry >>> 5;
}

const FIXED_LIT = (() => {
  const lens = new Array<number>(288);
  for (let i = 0; i <= 143; i++) lens[i] = 8;
  for (let i = 144; i <= 255; i++) lens[i] = 9;
  for (let i = 256; i <= 279; i++) lens[i] = 7;
  for (let i = 280; i <= 287; i++) lens[i] = 8;
  return buildHuffman(lens);
})();
const FIXED_DIST = buildHuffman(new Array<number>(32).fill(5));

function expandLengthRun(br: BitReader, lens: number[], sym: number, total: number): boolean {
  const val = sym === 16 ? (lens[lens.length - 1] ?? -1) : 0;
  const extraBits = sym === 16 ? 2 : sym === 17 ? 3 : 7;
  const base = sym === 18 ? 11 : 3;
  const extra = br.read(extraBits);
  if (val < 0 || extra < 0) return false;
  for (let k = 0; k < base + extra && lens.length < total; k++) lens.push(val);
  return true;
}

function readCodeLengths(br: BitReader, clTable: HuffmanTable, total: number): number[] | null {
  const lens: number[] = [];
  while (lens.length < total) {
    const sym = decodeSym(br, clTable);
    if (sym < 0) return null;
    if (sym < 16) lens.push(sym);
    else if (!expandLengthRun(br, lens, sym, total)) return null;
  }
  return lens;
}

function decodeDynamicTables(br: BitReader): { lit: HuffmanTable; dist: HuffmanTable } | null {
  const hlit = br.read(5);
  const hdist = br.read(5);
  const hclen = br.read(4);
  if (hlit < 0 || hdist < 0 || hclen < 0) return null;
  const clLens = new Array<number>(19).fill(0);
  for (let i = 0; i < hclen + 4; i++) {
    const v = br.read(3);
    if (v < 0) return null;
    clLens[CL_ORDER[i] ?? 0] = v;
  }
  const clTable = buildHuffman(clLens);
  const lens = clTable ? readCodeLengths(br, clTable, hlit + 257 + hdist + 1) : null;
  if (!lens) return null;
  const lit = buildHuffman(lens.slice(0, hlit + 257));
  const dist = buildHuffman(lens.slice(hlit + 257));
  return lit && dist ? { lit, dist } : null;
}

class OutputBuf {
  buf: Uint8Array;
  len = 0;
  exceeded = false;
  constructor(
    initialCap: number,
    readonly maxBytes: number,
  ) {
    this.buf = new Uint8Array(Math.min(Math.max(initialCap, 256), Math.max(256, maxBytes)));
  }
  ensure(extra: number): boolean {
    const needed = this.len + extra;
    if (needed > this.maxBytes) {
      this.exceeded = true;
      return false;
    }
    if (needed <= this.buf.length) return true;
    let next = this.buf.length * 2;
    while (next < needed) next *= 2;
    next = Math.min(next, this.maxBytes);
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
    return true;
  }
  pushByte(b: number): boolean {
    if (!this.ensure(1)) return false;
    this.buf[this.len++] = b;
    return true;
  }
  copyMatch(dist: number, length: number): boolean {
    if (dist <= 0 || dist > this.len || !this.ensure(length)) return false;
    for (let i = 0; i < length; i++) {
      this.buf[this.len] = this.buf[this.len - dist] ?? 0;
      this.len += 1;
    }
    return true;
  }
}

function inflateStoredBlock(br: BitReader, out: OutputBuf): boolean {
  br.alignByte();
  const len = br.read(16);
  const nlen = br.read(16);
  if (len < 0 || nlen < 0 || (len ^ nlen) !== 0xffff) return false;
  if (!out.ensure(len)) return false;
  for (let i = 0; i < len; i++) {
    const b = br.read(8);
    if (b < 0) return false;
    out.buf[out.len++] = b;
  }
  return true;
}

function decodeMatchCopy(br: BitReader, out: OutputBuf, sym: number, dist: HuffmanTable): boolean {
  const lenIdx = sym - 257;
  const lBase = LEN_BASE[lenIdx];
  const lExt = LEN_EXTRA[lenIdx];
  const lAdd = lExt !== undefined ? br.read(lExt) : -1;
  if (lBase === undefined || lAdd < 0) return false;
  const dSym = decodeSym(br, dist);
  const dBase = DIST_BASE[dSym];
  const dExt = DIST_EXTRA[dSym];
  const dAdd = dExt !== undefined ? br.read(dExt) : -1;
  return dSym >= 0 && dBase !== undefined && dAdd >= 0 && out.copyMatch(dBase + dAdd, lBase + lAdd);
}

function inflateHuffmanBlock(
  br: BitReader,
  out: OutputBuf,
  lit: HuffmanTable,
  dist: HuffmanTable,
): boolean {
  while (true) {
    const sym = decodeSym(br, lit);
    if (sym < 0) return false;
    if (sym === 256) return true;
    const ok = sym < 256 ? out.pushByte(sym) : decodeMatchCopy(br, out, sym, dist);
    if (!ok) return false;
  }
}

function inflateOneBlock(br: BitReader, out: OutputBuf, btype: number): boolean {
  if (btype === 0) return inflateStoredBlock(br, out);
  if (btype === 1) {
    return Boolean(FIXED_LIT && FIXED_DIST && inflateHuffmanBlock(br, out, FIXED_LIT, FIXED_DIST));
  }
  if (btype === 2) {
    const tables = decodeDynamicTables(br);
    return Boolean(tables && inflateHuffmanBlock(br, out, tables.lit, tables.dist));
  }
  return false;
}

export const MAX_IMAGE_PIXELS = 4096 * 4096;
export const MAX_IMAGE_DECODED_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_DECODED_BYTES = 128 * 1024 * 1024;

/**
 * Checks whether an image's declared dimensions stay within fixed safety caps
 * independent of what the untrusted document claims (#1015).
 */
export function isSafeImageDimensions(
  width: number,
  height: number,
  channels: number,
  maxPixels = MAX_IMAGE_PIXELS,
  maxBytes = MAX_IMAGE_DECODED_BYTES,
): boolean {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !Number.isInteger(channels) ||
    width <= 0 ||
    height <= 0 ||
    channels <= 0
  ) {
    return false;
  }
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > maxPixels) return false;
  const bytes = pixels * channels + height;
  return Number.isSafeInteger(bytes) && bytes <= maxBytes;
}

/**
 * Pure-TS synchronous zlib/Deflate decoder (RFC 1950/1951) with strict `maxBytes` cap.
 * Returns `null` on invalid streams, unsupported headers, or decompression limit exceeded.
 */
export function zlibInflateSync(
  data: Uint8Array,
  maxBytes = 16 * 1024 * 1024,
  onFailure?: (decoded: number, exceeded: boolean) => void,
): Uint8Array | null {
  if (!validHeader(data)) return null;
  return decode(data, maxBytes, onFailure)?.bytes ?? null;
}

function validHeader(data: Uint8Array) {
  if (data.length < 6) return false;
  const cmf = data[0] ?? 0;
  const flg = data[1] ?? 0;
  return (cmf & 0x0f) === 8 && ((cmf << 8) | flg) % 31 === 0 && (flg & 0x20) === 0;
}

/**
 * Pure-TS synchronous raw Deflate decoder (RFC 1951, no zlib header/checksum) with `maxBytes` cap.
 */
export function zlibInflateRawSync(
  data: Uint8Array,
  maxBytes = 16 * 1024 * 1024,
): Uint8Array | null {
  if (data.length === 0) return null;
  const br = new BitReader(data, 0);
  const out = new OutputBuf(Math.min(data.length * 4, maxBytes), maxBytes);
  let bfinal = 0;
  while (bfinal === 0) {
    bfinal = br.read(1);
    const btype = br.read(2);
    if (bfinal < 0 || !inflateOneBlock(br, out, btype)) return null;
  }
  return out.buf.slice(0, out.len);
}

/** Inline images have no separate stream /Length. Only accept a complete
 * zlib stream, returning its exact byte boundary including the checksum. */
export function zlibInflatePrefix(data: Uint8Array, maxBytes: number) {
  if (!validHeader(data)) return null;
  const result = decode(data, maxBytes, undefined, true);
  if (!result || result.consumed > data.length) return null;
  const checksum = new DataView(data.buffer, data.byteOffset + result.consumed - 4, 4).getUint32(0);
  return checksum === adler32(result.bytes) ? result : null;
}

function decode(
  data: Uint8Array,
  maxBytes: number,
  onFailure?: (decoded: number, exceeded: boolean) => void,
  requireLength = false,
) {
  if (!requireLength && data.byteLength >= DEFAULT_BINARY_WASM_THRESHOLD_BYTES) {
    try {
      const wasmOut = inflateZlibWithWasm(data, maxBytes);
      if (wasmOut !== null) return { bytes: wasmOut, consumed: data.length };
    } catch {
      // Fall back to pure-TS decoder on WASM trap or memory error.
    }
  }

  const br = new BitReader(data, 2);
  const out = new OutputBuf(Math.min(data.length * 4, maxBytes), maxBytes);
  let bfinal = 0;
  while (bfinal === 0) {
    bfinal = br.read(1);
    const btype = br.read(2);
    if (bfinal < 0 || !inflateOneBlock(br, out, btype)) {
      onFailure?.(out.len, out.exceeded);
      return null;
    }
  }
  // Huffman table lookups can read ahead by one or more full bytes.
  return { bytes: out.buf.slice(0, out.len), consumed: br.pos - Math.floor(br.bitCount / 8) + 4 };
}
