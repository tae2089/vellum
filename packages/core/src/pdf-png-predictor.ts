import { getPdfDictInt, getPdfDictRef, getPdfDictSubdict } from "./pdf-dict-read.js";
import { DEFAULT_BINARY_WASM_THRESHOLD_BYTES } from "./worker/binary-wasm-bridge.js";
import { unfilterPngRowsWithWasm } from "./worker/compute-wasm-bridge.js";

/** Parses `/DecodeParms << /Predictor N ... >>`, returning `1` if absent or `null` if unsupported. */
export function parseImagePredictor(dict: string): number | null {
  const parms = getPdfDictSubdict(dict, "/DecodeParms");
  if (!parms) {
    if (getPdfDictRef(dict, "/DecodeParms") !== undefined) return null;
    return 1;
  }
  const val = getPdfDictInt(parms, "/Predictor");
  if (val === undefined) return 1;
  if (val === 1 || (val >= 10 && val <= 15)) return val;
  return null;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function reconstructPixel(filter: number, val: number, a: number, b: number, c: number): number {
  if (filter === 1) return (val + a) & 0xff;
  if (filter === 2) return (val + b) & 0xff;
  if (filter === 3) return (val + ((a + b) >> 1)) & 0xff;
  if (filter === 4) return (val + paeth(a, b, c)) & 0xff;
  return val;
}

function unfilterSingleRow(
  raw: Uint8Array,
  out: Uint8Array,
  y: number,
  rowBytes: number,
  channels: number,
): boolean {
  const filter = raw[y * (rowBytes + 1)] ?? -1;
  if (filter < 0 || filter > 4) return false;
  const srcBase = y * (rowBytes + 1) + 1;
  const dstBase = y * rowBytes;
  for (let x = 0; x < rowBytes; x++) {
    const a = x >= channels ? (out[dstBase + x - channels] ?? 0) : 0;
    const b = y > 0 ? (out[dstBase - rowBytes + x] ?? 0) : 0;
    const c = y > 0 && x >= channels ? (out[dstBase - rowBytes + x - channels] ?? 0) : 0;
    out[dstBase + x] = reconstructPixel(filter, raw[srcBase + x] ?? 0, a, b, c);
  }
  return true;
}

/**
 * Reverses PNG row prediction filters (0=None, 1=Sub, 2=Up, 3=Average, 4=Paeth) for 8-bpc images (#799).
 * Returns `null` if input length is insufficient or a row filter byte is invalid.
 */
export function unfilterPngRows(
  raw: Uint8Array,
  width: number,
  height: number,
  channels: number,
): Uint8Array | null {
  const rowBytes = width * channels;
  if (raw.byteLength < (rowBytes + 1) * height) return null;
  if (raw.byteLength >= DEFAULT_BINARY_WASM_THRESHOLD_BYTES) {
    try {
      const wasmOut = unfilterPngRowsWithWasm(raw, width, height, channels);
      if (wasmOut !== null) return wasmOut;
    } catch {
      // Fall back to pure-TS row predictor reconstruction below.
    }
  }
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    if (!unfilterSingleRow(raw, out, y, rowBytes, channels)) return null;
  }
  return out;
}
