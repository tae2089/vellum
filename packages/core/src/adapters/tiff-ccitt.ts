import { VellumError } from "../errors.js";
import { decodeTiffCcittWithWasm } from "../worker/compute-wasm-bridge.js";

// Standard CCITT T.4 Modified Huffman codes: [bits, length, runValue]
// biome-ignore format: compact table keeps file under 400 lines
const WHITE_CODES: ReadonlyArray<readonly [number, number, number]> = [
  [0x35,8,0],[0x7,6,1],[0x7,4,2],[0x8,4,3],[0xb,4,4],[0xc,4,5],[0xe,4,6],[0xf,4,7],
  [0x13,5,8],[0x14,5,9],[0x7,5,10],[0x8,5,11],[0x8,6,12],[0x3,6,13],[0x34,6,14],[0x35,6,15],
  [0x2a,6,16],[0x2b,6,17],[0x27,7,18],[0xc,7,19],[0x8,7,20],[0x17,7,21],[0x3,7,22],[0x4,7,23],
  [0x28,7,24],[0x2b,7,25],[0x13,7,26],[0x24,7,27],[0x18,7,28],[0x2,8,29],[0x3,8,30],[0x1a,8,31],
  [0x1b,8,32],[0x12,8,33],[0x13,8,34],[0x14,8,35],[0x15,8,36],[0x16,8,37],[0x17,8,38],[0x28,8,39],
  [0x29,8,40],[0x2a,8,41],[0x2b,8,42],[0x2c,8,43],[0x2d,8,44],[0x4,8,45],[0x5,8,46],[0xa,8,47],
  [0xb,8,48],[0x52,8,49],[0x53,8,50],[0x54,8,51],[0x55,8,52],[0x24,8,53],[0x25,8,54],[0x58,8,55],
  [0x59,8,56],[0x5a,8,57],[0x5b,8,58],[0x4a,8,59],[0x4b,8,60],[0x32,8,61],[0x33,8,62],[0x34,8,63],
  [0x1b,5,64],[0x12,5,128],[0x17,6,192],[0x37,7,256],[0x36,8,320],[0x37,8,384],[0x64,8,448],[0x65,8,512],
  [0x68,8,576],[0x67,8,640],[0xcc,9,704],[0xcd,9,768],[0xd2,9,832],[0xd3,9,896],[0xd4,9,960],[0xd5,9,1024],
  [0xd6,9,1088],[0xd7,9,1152],[0xd8,9,1216],[0xd9,9,1280],[0xda,9,1344],[0xdb,9,1408],[0x98,9,1472],[0x99,9,1536],
  [0x9a,9,1600],[0x18,6,1664],[0x9b,9,1728],[0x8,11,1792],[0xc,11,1856],[0xd,11,1920],[0x12,12,1984],[0x13,12,2048],
  [0x14,12,2112],[0x15,12,2176],[0x16,12,2240],[0x17,12,2304],[0x1c,12,2368],[0x1d,12,2432],[0x1e,12,2496],[0x1f,12,2560],
  [0x1,12,-1],
];

// biome-ignore format: compact table keeps file under 400 lines
const BLACK_CODES: ReadonlyArray<readonly [number, number, number]> = [
  [0x37,10,0],[0x2,3,1],[0x3,2,2],[0x2,2,3],[0x3,3,4],[0x3,4,5],[0x2,4,6],[0x3,5,7],
  [0x5,6,8],[0x4,6,9],[0x4,7,10],[0x5,7,11],[0x7,7,12],[0x4,8,13],[0x7,8,14],[0x18,9,15],
  [0x17,10,16],[0x18,10,17],[0x8,10,18],[0x67,11,19],[0x68,11,20],[0x6c,11,21],[0x37,11,22],[0x28,11,23],
  [0x17,11,24],[0x18,11,25],[0xca,12,26],[0xcb,12,27],[0xcc,12,28],[0xcd,12,29],[0x68,12,30],[0x69,12,31],
  [0x6a,12,32],[0x6b,12,33],[0xd2,12,34],[0xd3,12,35],[0xd4,12,36],[0xd5,12,37],[0xd6,12,38],[0xd7,12,39],
  [0x6c,12,40],[0x6d,12,41],[0xda,12,42],[0xdb,12,43],[0x54,12,44],[0x55,12,45],[0x56,12,46],[0x57,12,47],
  [0x64,12,48],[0x65,12,49],[0x52,12,50],[0x53,12,51],[0x24,12,52],[0x37,12,53],[0x38,12,54],[0x27,12,55],
  [0x28,12,56],[0x58,12,57],[0x59,12,58],[0x2b,12,59],[0x2c,12,60],[0x5a,12,61],[0x66,12,62],[0x67,12,63],
  [0xf,10,64],[0xc8,12,128],[0xc9,12,192],[0x5b,12,256],[0x33,12,320],[0x34,12,384],[0x35,12,448],[0x6c,13,512],
  [0x6d,13,576],[0x4a,13,640],[0x4b,13,704],[0x4c,13,768],[0x4d,13,832],[0x72,13,896],[0x73,13,960],[0x74,13,1024],
  [0x75,13,1088],[0x76,13,1152],[0x77,13,1216],[0x52,13,1280],[0x53,13,1344],[0x54,13,1408],[0x55,13,1472],[0x5a,13,1536],
  [0x5b,13,1600],[0x64,13,1664],[0x65,13,1728],[0x8,11,1792],[0xc,11,1856],[0xd,11,1920],[0x12,12,1984],[0x13,12,2048],
  [0x14,12,2112],[0x15,12,2176],[0x16,12,2240],[0x17,12,2304],[0x1c,12,2368],[0x1d,12,2432],[0x1e,12,2496],[0x1f,12,2560],
  [0x1,12,-1],
];

// biome-ignore format: compact table keeps file under 400 lines
const MODE_CODES: ReadonlyArray<readonly [number, number, number]> = [
  [0x1,1,2],[0x1,3,1],[0x1,4,0],[0x3,3,3],[0x2,3,4],[0x3,6,5],[0x2,6,6],[0x3,7,7],[0x2,7,8],[0x1,12,-1],
];

const VERTICAL_DELTAS = [0, 0, 0, 1, -1, 2, -2, 3, -3] as const;

interface TrieNode {
  val: number | null;
  z?: TrieNode;
  o?: TrieNode;
}

function buildTrie(table: ReadonlyArray<readonly [number, number, number]>): TrieNode {
  const root: TrieNode = { val: null };
  for (const [bits, len, val] of table) {
    let node = root;
    for (let i = len - 1; i >= 0; i--) {
      const bit = (bits >> i) & 1;
      if (bit === 0) {
        if (!node.z) node.z = { val: null };
        node = node.z;
      } else {
        if (!node.o) node.o = { val: null };
        node = node.o;
      }
    }
    node.val = val;
  }
  return root;
}

const WHITE_TRIE = buildTrie(WHITE_CODES);
const BLACK_TRIE = buildTrie(BLACK_CODES);
const MODE_TRIE = buildTrie(MODE_CODES);

interface BitReader {
  src: Uint8Array;
  pos: number;
  end: number;
}

function readBit(r: BitReader): number {
  if (r.pos >= r.end) return -1;
  const b = r.src[r.pos >> 3] ?? 0;
  const bit = (b >> (7 - (r.pos & 7))) & 1;
  r.pos += 1;
  return bit;
}

function decodeTrie(r: BitReader, root: TrieNode): number {
  let node: TrieNode | undefined = root;
  while (node) {
    const bit = readBit(r);
    if (bit < 0) return -1;
    node = bit === 0 ? node.z : node.o;
    if (!node) throw new VellumError("DOCUMENT_OPEN_FAILED", "Corrupt CCITT fax bitstream.");
    if (node.val !== null) return node.val;
  }
  return -1;
}

function readRunLength(r: BitReader, isWhite: boolean): number {
  const trie = isWhite ? WHITE_TRIE : BLACK_TRIE;
  let total = 0;
  while (true) {
    const v = decodeTrie(r, trie);
    if (v < 0) return v;
    total += v;
    if (v < 64) return total;
  }
}

function findNextChange(
  refLine: Uint8Array,
  start: number,
  width: number,
  targetColor: number,
): number {
  let idx = Math.max(0, start);
  while (idx < width && refLine[idx] === targetColor) idx += 1;
  return idx;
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

function decodeG3Line(r: BitReader, cur: Uint8Array, width: number): boolean {
  cur.fill(0);
  let x = 0;
  let isWhite = true;
  while (x < width) {
    const run = readRunLength(r, isWhite);
    if (run < 0) return x > 0 || run === -1;
    const end = Math.min(width, x + run);
    if (!isWhite) cur.fill(1, x, end);
    x = end;
    isWhite = !isWhite;
  }
  return true;
}

function seekG3Eol(r: BitReader): void {
  let zeros = 0;
  while (r.pos < r.end) {
    const bit = readBit(r);
    if (bit === 0) zeros += 1;
    else if (bit === 1 && zeros >= 11) break;
    else zeros = 0;
  }
}

const BIT_REVERSE_TABLE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let v = i;
  let r = 0;
  for (let b = 0; b < 8; b++) {
    r = (r << 1) | (v & 1);
    v >>= 1;
  }
  BIT_REVERSE_TABLE[i] = r;
}

/** Reverses bit ordering of every byte when TIFF `FillOrder = 2` (LSB-to-MSB) (#829). */
export function reverseBitOrderBytes(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.byteLength);
  for (let i = 0; i < src.byteLength; i++) {
    out[i] = BIT_REVERSE_TABLE[src[i] ?? 0] ?? 0;
  }
  return out;
}

/**
 * Decodes CCITT Group 3 1D/2D (compression 2 = byte-aligned no-EOL, 3 = T.4 with optional 2D tag bit) (#829).
 */
export function decodeCcittGroup3(
  src: Uint8Array,
  width: number,
  height: number,
  hasEol: boolean,
  is2d = false,
): Uint8Array {
  if (width * height >= 32 * 1024) {
    const flags = (hasEol ? 2 : 0) | (is2d ? 4 : 0);
    try {
      const wasmOut = decodeTiffCcittWithWasm(src, width, height, flags, 1);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to pure-TS Group 3 decoder below.
    }
  }
  const rowBytes = Math.ceil(width / 8);
  const out = new Uint8Array(rowBytes * height);
  const r: BitReader = { src, pos: 0, end: src.byteLength * 8 };
  let ref = new Uint8Array(width);
  let cur = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    if (hasEol) seekG3Eol(r);
    else if ((r.pos & 7) !== 0) r.pos += 8 - (r.pos & 7);
    const is1dRow = !is2d || readBit(r) === 1;
    cur.fill(0);
    if (is1dRow) decodeG3Line(r, cur, width);
    else decodeG4Row(r, ref, cur, width);
    packPixelsToBilevel(cur, width, out, y * rowBytes);
    const tmp = ref;
    ref = cur;
    cur = tmp;
  }
  return out;
}

function decodeG4Horizontal(
  r: BitReader,
  cur: Uint8Array,
  a0: number,
  color: number,
  width: number,
): number {
  const run1 = Math.max(0, readRunLength(r, color === 0));
  const run2 = Math.max(0, readRunLength(r, color !== 0));
  const end1 = Math.min(width, a0 + run1);
  if (color === 1) cur.fill(1, a0, end1);
  const end2 = Math.min(width, end1 + run2);
  if (color === 0) cur.fill(1, end1, end2);
  return end2;
}

function findB1(ref: Uint8Array, a0: number, color: number, width: number): number {
  let idx = Math.max(a0, 0);
  if (a0 >= 0 && ref[a0] !== color) idx = findNextChange(ref, a0, width, 1 - color);
  else if (a0 < 0 && ref[0] === 1 && color === 0) return 0;
  return findNextChange(ref, idx, width, color);
}

function decodeG4Row(r: BitReader, ref: Uint8Array, cur: Uint8Array, width: number): void {
  cur.fill(0);
  let a0 = -1;
  let color = 0;
  while (a0 < width && r.pos < r.end) {
    const mode = decodeTrie(r, MODE_TRIE);
    if (mode === -1) break;
    const startX = Math.max(a0, 0);
    const b1 = findB1(ref, a0, color, width);
    if (mode === 0) {
      const b2 = findNextChange(ref, b1, width, 1 - color);
      if (color === 1) cur.fill(1, startX, Math.min(width, b2));
      a0 = b2;
    } else if (mode === 1) {
      a0 = decodeG4Horizontal(r, cur, startX, color, width);
    } else {
      const a1 = Math.max(startX, Math.min(width, b1 + (VERTICAL_DELTAS[mode] ?? 0)));
      if (color === 1) cur.fill(1, startX, a1);
      a0 = a1;
      color = 1 - color;
    }
  }
}

/** Decodes CCITT Group 4 2D MMR (compression 4) into packed 1-bit bilevel bytes (0=white, 1=black). */
export function decodeCcittGroup4(src: Uint8Array, width: number, height: number): Uint8Array {
  if (width * height >= 32 * 1024) {
    try {
      const wasmOut = decodeTiffCcittWithWasm(src, width, height, 1, 1);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to pure-TS Group 4 decoder below.
    }
  }
  const rowBytes = Math.ceil(width / 8);
  const out = new Uint8Array(rowBytes * height);
  const r: BitReader = { src, pos: 0, end: src.byteLength * 8 };
  let ref = new Uint8Array(width);
  let cur = new Uint8Array(width);
  for (let y = 0; y < height; y++) {
    decodeG4Row(r, ref, cur, width);
    packPixelsToBilevel(cur, width, out, y * rowBytes);
    const tmp = ref;
    ref = cur;
    cur = tmp;
  }
  return out;
}
