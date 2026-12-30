import { scanTextLine } from "./text-line-scan.js";
import type { TiffPageDescriptor } from "./tiff-ifd.js";

const DXF_COMPLEX_RE = /\b(?:DIMENSION|LEADER|POLYLINE)\b/;
const DXF_ESCAPED_TEXT_RE = /\\(?:U\+[0-9A-Fa-f]{4}|[A-Za-z])|%%[A-Za-z%]/;

const DXF_TEXT_ALIGN_CODES = new Set([71, 72, 73]);
const DXF_EXTRUSION_CODES = new Set([210, 220, 230]);

function isUnsupportedTextOrMetaPair(currentKind: string, code: number, value: string): boolean {
  const isText = currentKind === "TEXT" || currentKind === "MTEXT";
  if (isText && (code === 50 || DXF_TEXT_ALIGN_CODES.has(code))) return true;
  if (currentKind === "MTEXT" && code === 3) return true;
  if (code === 1 && DXF_ESCAPED_TEXT_RE.test(value)) return true;
  return false;
}

function isUnsupportedDxfPair(currentKind: string, code: number, value: string): boolean {
  if ((code === 60 && value !== "0") || (code === 67 && value === "1")) return true;
  if (code === 62 && value === "0") return true; // BYBLOCK inheritance
  if (DXF_EXTRUSION_CODES.has(code)) return true; // extrusion vector
  if (code === 42 && (currentKind === "LWPOLYLINE" || currentKind === "HATCH")) return true;
  if (currentKind === "HATCH" && code === 78 && Number(value) > 0) return true; // explicit pattern lines
  return isUnsupportedTextOrMetaPair(currentKind, code, value);
}

/**
 * Returns `true` when `dxfText` uses entities or group codes where the streaming
 * Rust/WASM DXF parser diverges from the full TypeScript parser (#1181).
 */
export function hasUnsupportedDxfWasmFeatures(dxfText: string): boolean {
  if (DXF_COMPLEX_RE.test(dxfText)) return true;
  let currentKind = "";
  let blockNames: Set<string> | null = null;
  let pos = 0;
  while (pos < dxfText.length) {
    const codeLine = scanTextLine(dxfText, pos);
    if (codeLine.next === dxfText.length) break;
    const valueLine = scanTextLine(dxfText, codeLine.next);
    const code = Number.parseInt(dxfText.slice(pos, codeLine.end).trim(), 10);
    const value = dxfText.slice(codeLine.next, valueLine.end).trim();
    pos = valueLine.next;
    if (!Number.isFinite(code)) continue;
    if (code === 0) {
      currentKind = value.toUpperCase();
      continue;
    }
    if (currentKind === "BLOCK" && code === 2 && value) {
      blockNames ??= new Set();
      blockNames.add(value);
    } else if (
      currentKind === "INSERT" &&
      code === 2 &&
      value &&
      blockNames &&
      !blockNames.has(value)
    ) {
      // Case-insensitive block name resolution differs from Rust's case-sensitive BTreeMap.
      return true;
    }
    if (isUnsupportedDxfPair(currentKind, code, value)) return true;
  }
  return false;
}

function readTiffU16(bytes: Uint8Array, off: number, le: boolean): number {
  if (off + 2 > bytes.byteLength) return 0;
  return le
    ? (bytes[off] ?? 0) | ((bytes[off + 1] ?? 0) << 8)
    : ((bytes[off] ?? 0) << 8) | (bytes[off + 1] ?? 0);
}

function readTiffU32(bytes: Uint8Array, off: number, le: boolean): number {
  if (off + 4 > bytes.byteLength) return 0;
  return le
    ? ((bytes[off] ?? 0) |
        ((bytes[off + 1] ?? 0) << 8) |
        ((bytes[off + 2] ?? 0) << 16) |
        ((bytes[off + 3] ?? 0) << 24)) >>>
        0
    : (((bytes[off] ?? 0) << 24) |
        ((bytes[off + 1] ?? 0) << 16) |
        ((bytes[off + 2] ?? 0) << 8) |
        (bytes[off + 3] ?? 0)) >>>
        0;
}

/**
 * Checks whether the TIFF IFD chain contains thumbnail subfile IFDs (`NewSubfileType & 1`).
 * TS skips thumbnail IFDs while Rust indexes every IFD, which would shift `pageIndex` (#1181).
 */
export function hasSkippedTiffThumbnailIfd(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 8) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d;
  if ((!le && !be) || readTiffU16(bytes, 2, le) !== 42) return false;
  let off = readTiffU32(bytes, 4, le);
  const visited = new Set<number>();
  while (off !== 0 && !visited.has(off) && visited.size < 1024 && off + 2 <= bytes.byteLength) {
    visited.add(off);
    const count = readTiffU16(bytes, off, le);
    for (let i = 0; i < count; i++) {
      const e = off + 2 + i * 12;
      if (e + 12 > bytes.byteLength) return true;
      if (readTiffU16(bytes, e, le) === 254 && (readTiffU32(bytes, e + 8, le) & 1) !== 0) {
        return true;
      }
    }
    off = readTiffU32(bytes, off + 2 + count * 12, le);
  }
  return false;
}

/**
 * Returns `true` only when `desc` matches the exact subset where `tiff_dicom.rs`
 * produces byte-identical RGBA output to the TypeScript TIFF decoder (#1181).
 */
export function isTiffPageSupportedByWasm(desc: TiffPageDescriptor, bytes?: Uint8Array): boolean {
  if (desc.unsupportedReason || desc.compression !== 1) return false;
  if (desc.bitsPerSample !== 8) return false;
  if (desc.samplesPerPixel !== 1 && desc.samplesPerPixel !== 3 && desc.samplesPerPixel !== 4) {
    return false;
  }
  if (desc.planarConfiguration === 2) return false;
  if ((desc.fillOrder ?? 1) !== 1 || (desc.predictor ?? 1) !== 1) return false;
  if (desc.tileWidth || desc.tileLength || desc.colorMap?.length) return false;
  if (desc.extraSamples?.some((v) => v === 1)) return false;
  const photometricOk =
    desc.samplesPerPixel === 1 ? desc.photometric === 1 : desc.photometric === 2;
  if (!photometricOk) return false;
  if (bytes && hasSkippedTiffThumbnailIfd(bytes)) return false;
  return true;
}
