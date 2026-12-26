import { VellumError } from "../errors.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "../worker/binary-wasm-bridge.js";
import { decodeTiffLzwWithWasm } from "../worker/compute-wasm-bridge.js";

const CLEAR_CODE = 256;
const EOI_CODE = 257;
const FIRST_CODE = 258;
const MAX_DICT_SIZE = 4096;

interface LzwReader {
  src: Uint8Array;
  bitPos: number;
  totalBits: number;
}

function readBitsMsb(reader: LzwReader, bitWidth: number): number {
  if (reader.bitPos + bitWidth > reader.totalBits) return EOI_CODE;
  let value = 0;
  let bitsLeft = bitWidth;
  while (bitsLeft > 0) {
    const byteIdx = reader.bitPos >> 3;
    const bitInByte = reader.bitPos & 7;
    const avail = Math.min(bitsLeft, 8 - bitInByte);
    const shift = 8 - bitInByte - avail;
    const mask = (1 << avail) - 1;
    value = (value << avail) | (((reader.src[byteIdx] ?? 0) >> shift) & mask);
    reader.bitPos += avail;
    bitsLeft -= avail;
  }
  return value;
}

function writeString(
  out: Uint8Array,
  di: number,
  maxLen: number,
  prefix: Int16Array,
  suffix: Uint8Array,
  code: number,
  stack: Uint8Array,
): { nextDi: number; firstByte: number } {
  let sp = 0;
  let cur = code;
  while (cur >= 0 && sp < MAX_DICT_SIZE) {
    stack[sp++] = suffix[cur] ?? 0;
    cur = prefix[cur] ?? -1;
  }
  const firstByte = sp > 0 ? (stack[sp - 1] ?? 0) : 0;
  let nextDi = di;
  for (let i = sp - 1; i >= 0 && nextDi < maxLen; i--) {
    out[nextDi++] = stack[i] ?? 0;
  }
  return { nextDi, firstByte };
}

function bumpBitWidth(nextCode: number, bitWidth: number): number {
  if (nextCode === 511) return 10;
  if (nextCode === 1023) return 11;
  if (nextCode === 2047) return 12;
  return bitWidth;
}

function decodeLzwCode(
  code: number,
  oldCode: number,
  nextCode: number,
  out: Uint8Array,
  di: number,
  maxLen: number,
  prefix: Int16Array,
  suffix: Uint8Array,
  stack: Uint8Array,
): { nextDi: number; firstByte: number } {
  if (code < nextCode) return writeString(out, di, maxLen, prefix, suffix, code, stack);
  if (code === nextCode) {
    const res = writeString(out, di, maxLen, prefix, suffix, oldCode, stack);
    if (res.nextDi < maxLen) out[res.nextDi++] = res.firstByte;
    return res;
  }
  throw new VellumError("DOCUMENT_OPEN_FAILED", `Corrupt TIFF LZW code: ${code}.`);
}

/**
 * Decodes a TIFF 6.0 MSB-first LZW byte stream (9–12 bit variable codes,
 * early code-size increment per TIFF specification).
 */
export function decodeTiffLzw(src: Uint8Array, maxLen: number): Uint8Array {
  if (maxLen >= DEFAULT_BINARY_WASM_THRESHOLD_BYTES) {
    try {
      const wasmOut = decodeTiffLzwWithWasm(src, maxLen);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to pure-TS LZW decode below.
    }
  }
  const out = new Uint8Array(maxLen);
  const prefix = new Int16Array(MAX_DICT_SIZE).fill(-1);
  const suffix = new Uint8Array(MAX_DICT_SIZE);
  const stack = new Uint8Array(MAX_DICT_SIZE);
  for (let i = 0; i < 256; i++) suffix[i] = i;

  const reader: LzwReader = { src, bitPos: 0, totalBits: src.byteLength * 8 };
  let bitWidth = 9;
  let nextCode = FIRST_CODE;
  let oldCode = -1;
  let di = 0;

  while (di < maxLen) {
    const code = readBitsMsb(reader, bitWidth);
    if (code === EOI_CODE) break;
    if (code === CLEAR_CODE) {
      bitWidth = 9;
      nextCode = FIRST_CODE;
      oldCode = -1;
      continue;
    }
    if (oldCode === -1) {
      if (code >= 256) {
        throw new VellumError(
          "DOCUMENT_OPEN_FAILED",
          "Corrupt TIFF LZW stream (invalid first code).",
        );
      }
      out[di++] = code;
      oldCode = code;
      continue;
    }
    const res = decodeLzwCode(code, oldCode, nextCode, out, di, maxLen, prefix, suffix, stack);
    di = res.nextDi;
    if (nextCode < MAX_DICT_SIZE) {
      prefix[nextCode] = oldCode;
      suffix[nextCode] = res.firstByte;
      nextCode += 1;
      bitWidth = bumpBitWidth(nextCode, bitWidth);
    }
    oldCode = code;
  }
  return out.subarray(0, di);
}

function applyPredictor8(data: Uint8Array, width: number, height: number, spp: number): void {
  const rowBytes = width * spp;
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = spp; x < rowBytes; x++) {
      const idx = rowOff + x;
      if (idx >= data.byteLength) return;
      data[idx] = ((data[idx] ?? 0) + (data[idx - spp] ?? 0)) & 0xff;
    }
  }
}

function applyPredictor16(
  data: Uint8Array,
  width: number,
  height: number,
  spp: number,
  littleEndian: boolean,
): void {
  const rowBytes = width * spp * 2;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let x = spp; x < width * spp; x++) {
      const idx = rowOff + x * 2;
      if (idx + 1 >= data.byteLength) return;
      const sum =
        (view.getUint16(idx, littleEndian) + view.getUint16(idx - spp * 2, littleEndian)) & 0xffff;
      view.setUint16(idx, sum, littleEndian);
    }
  }
}

/** Applies TIFF horizontal differencing predictor (Tag 317 = 2) honoring file endianness (#806). */
export function applyHorizontalPredictor(
  data: Uint8Array,
  width: number,
  height: number,
  samplesPerPixel: number,
  bitsPerSample: number,
  littleEndian = false,
): Uint8Array {
  if (bitsPerSample === 8) applyPredictor8(data, width, height, samplesPerPixel);
  else if (bitsPerSample === 16)
    applyPredictor16(data, width, height, samplesPerPixel, littleEndian);
  return data;
}
