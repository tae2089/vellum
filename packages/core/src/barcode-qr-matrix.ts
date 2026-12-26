import { concatBytes } from "./pdf-crypto.js";

const UTF8_ENC = new TextEncoder();

// --- GF(256) & Reed-Solomon for QR Code (poly 0x11d) ---
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255] ?? 0;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] ?? 0) + (GF_LOG[b] ?? 0)] ?? 0;
}

function rsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i] ?? 1;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ (poly[j] ?? 0);
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j] ?? 0, root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, eccLen: number): Uint8Array {
  const gen = rsGenerator(eccLen);
  const rem = new Uint8Array(eccLen);
  for (const byte of data) {
    const factor = byte ^ (rem[0] ?? 0);
    rem.copyWithin(0, 1);
    rem[eccLen - 1] = 0;
    for (let j = 0; j < eccLen; j++) {
      rem[j] = (rem[j] ?? 0) ^ gfMul(gen[j + 1] ?? 0, factor);
    }
  }
  return rem;
}

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  eccCodewords: number;
  alignCenter: number | null;
}

const QR_VERSIONS_L: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, eccCodewords: 7, alignCenter: null },
  { version: 2, size: 25, dataCodewords: 34, eccCodewords: 10, alignCenter: 18 },
  { version: 3, size: 29, dataCodewords: 55, eccCodewords: 15, alignCenter: 22 },
  { version: 4, size: 33, dataCodewords: 80, eccCodewords: 20, alignCenter: 26 },
];

export interface QrCodeResult {
  version: number;
  size: number;
  matrix: boolean[][];
  svg: string;
}

function setCell<T>(grid: T[][], r: number, c: number, val: T): void {
  const row = grid[r];
  if (row && c >= 0 && c < row.length) row[c] = val;
}

function placeFinder(grid: (boolean | null)[][], r0: number, c0: number, size: number): void {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = r0 + dr;
      const c = c0 + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setCell(grid, r, c, inOuter && (onBorder || inCenter));
    }
  }
}

function placeAlignment(grid: (boolean | null)[][], center: number): void {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      setCell(grid, center + dr, center + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  }
}

function reserveIfEmpty(grid: (boolean | null)[][], r: number, c: number, val: boolean): void {
  const row = grid[r];
  if (row && row[c] === null) row[c] = val;
}

function reserveFormatAndTiming(grid: (boolean | null)[][], spec: QrVersionSpec): void {
  const { size, alignCenter } = spec;
  placeFinder(grid, 0, 0, size);
  placeFinder(grid, 0, size - 7, size);
  placeFinder(grid, size - 7, 0, size);
  if (alignCenter !== null) placeAlignment(grid, alignCenter);
  for (let i = 8; i < size - 8; i++) {
    const bit = i % 2 === 0;
    reserveIfEmpty(grid, 6, i, bit);
    reserveIfEmpty(grid, i, 6, bit);
  }
  setCell(grid, size - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    reserveIfEmpty(grid, 8, i, false);
    reserveIfEmpty(grid, i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    reserveIfEmpty(grid, 8, size - 1 - i, false);
    reserveIfEmpty(grid, size - 1 - i, 8, false);
  }
}

// BCH(15,5) format bits for ECC Level L (01) + mask 0 (000) XOR 101010000010010
const FORMAT_BITS_L_M0 = "111011111000100";

function writeFormatBits(matrix: boolean[][], size: number): void {
  const bitAt = (i: number): boolean => FORMAT_BITS_L_M0[14 - i] === "1";
  // ISO/IEC 18004 Copy 1 around the top-left finder pattern (#1520).
  for (let i = 0; i < 6; i++) setCell(matrix, i, 8, bitAt(i));
  setCell(matrix, 7, 8, bitAt(6));
  setCell(matrix, 8, 8, bitAt(7));
  setCell(matrix, 8, 7, bitAt(8));
  for (let i = 9; i < 15; i++) setCell(matrix, 8, 14 - i, bitAt(i));
  // Copy 2 split across top-right and bottom-left finder patterns.
  for (let i = 0; i < 8; i++) setCell(matrix, 8, size - 1 - i, bitAt(i));
  for (let i = 0; i < 7; i++) setCell(matrix, size - 7 + i, 8, bitAt(8 + i));
}

function buildQrDataCodewords(bytes: Uint8Array, dataLen: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataLen * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const out = new Uint8Array(dataLen);
  const written = bits.length / 8;
  for (let i = 0; i < written; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | (bits[i * 8 + b] ?? 0);
    out[i] = byte;
  }
  const pads = [0xec, 0x11];
  for (let i = written; i < dataLen; i++) out[i] = pads[(i - written) % 2] ?? 0xec;
  return out;
}

function bytesToBits(allBytes: Uint8Array): boolean[] {
  const bitStream: boolean[] = [];
  for (const b of allBytes) {
    for (let i = 7; i >= 0; i--) bitStream.push(((b >>> i) & 1) === 1);
  }
  return bitStream;
}

function writeZigzagRow(
  grid: (boolean | null)[][],
  row: number,
  col: number,
  bitStream: readonly boolean[],
  cursor: { idx: number },
): void {
  const line = grid[row];
  if (!line) return;
  for (const c of [col, col - 1]) {
    if (line[c] === null) {
      const rawBit = bitStream[cursor.idx++] ?? false;
      line[c] = (row + c) % 2 === 0 ? !rawBit : rawBit;
    }
  }
}

function fillZigzagBits(grid: (boolean | null)[][], allBytes: Uint8Array, size: number): void {
  const bitStream = bytesToBits(allBytes);
  const cursor = { idx: 0 };
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      writeZigzagRow(grid, row, col, bitStream, cursor);
    }
    upward = !upward;
  }
}

function renderQrSvg(matrix: readonly boolean[][], size: number): string {
  const q = 2;
  const total = size + q * 2;
  const rects: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r]?.[c]) {
        rects.push(`<rect x="${c + q}" y="${r + q}" width="1" height="1" fill="#000"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/>${rects.join("")}</svg>`;
}

/** Encodes up to 78 UTF-8 bytes into a QR Code (Version 1–4, Byte mode, ECC Level L, Mask 0). */
export function encodeQrCode(payload: string): QrCodeResult {
  const bytes = UTF8_ENC.encode(payload);
  const spec = QR_VERSIONS_L.find((v) => bytes.length <= v.dataCodewords - 2);
  if (!spec) {
    throw new Error(`QR payload too long (${bytes.length} bytes; max 78 bytes for v1-v4 ECC-L).`);
  }
  const data = buildQrDataCodewords(bytes, spec.dataCodewords);
  const ecc = rsComputeEcc(data, spec.eccCodewords);
  const grid: (boolean | null)[][] = Array.from({ length: spec.size }, () =>
    Array.from({ length: spec.size }, () => null),
  );
  reserveFormatAndTiming(grid, spec);
  fillZigzagBits(grid, concatBytes([data, ecc]), spec.size);
  const matrix = grid.map((r) => r.map((v) => Boolean(v)));
  writeFormatBits(matrix, spec.size);
  return { version: spec.version, size: spec.size, matrix, svg: renderQrSvg(matrix, spec.size) };
}
