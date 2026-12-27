import type { DicomPixelArray } from "./dicom-pixel.js";
import { decodeBoundedDicomText, parseDicomTagLength, trimDicomTagText } from "./dicom-tags.js";

export type DicomVoiLutFunction = "LINEAR" | "LINEAR_EXACT" | "SIGMOID";

export interface DicomVoiLut {
  entries: number;
  firstMapped: number;
  bitsPerEntry: number;
  values: Uint8Array | Uint16Array;
}

export interface DicomRawPaddingTag {
  rawUint16: number;
  vr: string;
}

export interface DicomPaddingRange {
  min: number;
  max: number;
}

export const DICOM_VOI_LUT_WARNING =
  "DICOM VOI LUT (0028,3010) could not be applied; falling back to linear window/level.";
export const DICOM_VOI_FUNCTION_WARNING =
  "DICOM VOI LUT Function (0028,1056) is unsupported; falling back to LINEAR.";
export const DICOM_DISPLAY_ONLY_WARNING =
  "Compressed DICOM only retains 8-bit display pixels; original modality units cannot be recovered during window/level adjustment.";

const ITEM_TAG = 0xe000fffe;
const ITEM_DELIM_TAG = 0xe00dfffe;
const SEQ_DELIM_TAG = 0xe0ddfffe;
const LUT_DESCRIPTOR_TAG = 0x00283002;
const LUT_DATA_TAG = 0x00283006;

/** Parses DICOM VOI LUT Function (0028,1056) text. Returns warning when unrecognized (#1686). */
export function parseVoiLutFunctionText(text: string): {
  fn: DicomVoiLutFunction;
  warning?: string;
} {
  const upper = text.toUpperCase();
  if (upper === "" || upper === "LINEAR") return { fn: "LINEAR" };
  if (upper === "LINEAR_EXACT") return { fn: "LINEAR_EXACT" };
  if (upper === "SIGMOID") return { fn: "SIGMOID" };
  return { fn: "LINEAR", warning: DICOM_VOI_FUNCTION_WARNING };
}

/** Parses DICOM VOI LUT Function (0028,1056) bytes. Returns warning when unrecognized (#1686). */
export function parseVoiLutFunction(raw: Uint8Array): {
  fn: DicomVoiLutFunction;
  warning?: string;
} {
  return parseVoiLutFunctionText(trimDicomTagText(decodeBoundedDicomText(raw).text));
}

/** Evaluates DICOM PS3.3 C.11.2.1.3.2 SIGMOID VOI LUT function mapping to 0..255 (#1686). */
export function evaluateSigmoidWindow(
  modalityValue: number,
  windowCenter: number,
  windowWidth: number,
  invert: boolean,
): number {
  const safeWidth = Math.max(1e-6, windowWidth);
  const exponent = (-4 * (modalityValue - windowCenter)) / safeWidth;
  const raw = 255 / (1 + Math.exp(exponent));
  const norm = Math.max(0, Math.min(255, Math.round(raw)));
  return invert ? 255 - norm : norm;
}

/** Maps a modality pixel value through a parsed VOI LUT (0028,3010) to 0..255 (#1686). */
export function evaluateVoiLut(lut: DicomVoiLut, modalityValue: number, invert: boolean): number {
  const rawIdx = Math.floor(modalityValue) - lut.firstMapped;
  const idx = rawIdx < 0 ? 0 : rawIdx >= lut.entries ? lut.entries - 1 : rawIdx;
  const entry = lut.values[idx] ?? 0;
  const maxOut = Math.max(1, (1 << lut.bitsPerEntry) - 1);
  const norm = Math.max(0, Math.min(255, Math.round((Math.min(entry, maxOut) / maxOut) * 255)));
  return invert ? 255 - norm : norm;
}

function decodeLutDescriptor(
  view: DataView,
  dataStart: number,
  length: number,
  vr: string,
  pixelRepresentation: number,
): { entries: number; firstMapped: number; bitsPerEntry: number } | null {
  if (length < 6) return null;
  const rawEntries = view.getUint16(dataStart, true);
  const entries = rawEntries === 0 ? 65_536 : rawEntries;
  const isSigned = vr === "SS" || (vr !== "US" && pixelRepresentation === 1);
  const firstMapped = isSigned
    ? view.getInt16(dataStart + 2, true)
    : view.getUint16(dataStart + 2, true);
  const bitsPerEntry = view.getUint16(dataStart + 4, true);
  if (bitsPerEntry < 1 || bitsPerEntry > 16) return null;
  return { entries, firstMapped, bitsPerEntry };
}

function buildVoiLutValues(
  entries: number,
  bitsPerEntry: number,
  dataBytes: Uint8Array,
): Uint8Array | Uint16Array | null {
  if (dataBytes.byteLength >= entries * 2) {
    const out = new Uint16Array(entries);
    const dv = new DataView(dataBytes.buffer, dataBytes.byteOffset, dataBytes.byteLength);
    for (let i = 0; i < entries; i++) out[i] = dv.getUint16(i * 2, true);
    return out;
  }
  if (bitsPerEntry <= 8 && dataBytes.byteLength >= entries) {
    return dataBytes.slice(0, entries);
  }
  return null;
}

function parseVoiLutItem(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  end: number,
  implicitVr: boolean,
  defined: boolean,
  pixelRepresentation: number,
): { lut: DicomVoiLut | null; nextCursor: number } {
  let cursor = start;
  let descriptor: { entries: number; firstMapped: number; bitsPerEntry: number } | null = null;
  let dataBytes: Uint8Array | null = null;

  while (cursor + 8 <= end) {
    if (view.getUint32(cursor, true) === ITEM_DELIM_TAG) {
      cursor += 8;
      break;
    }
    const tag = (view.getUint16(cursor, true) << 16) | view.getUint16(cursor + 2, true);
    const header = parseDicomTagLength(view, bytes, cursor, implicitVr);
    if (!header || header.length === 0xffffffff) break;
    const next = header.dataStart + header.length;
    if (next > end) break;
    if (tag === LUT_DESCRIPTOR_TAG) {
      descriptor = decodeLutDescriptor(
        view,
        header.dataStart,
        header.length,
        header.vr,
        pixelRepresentation,
      );
    } else if (tag === LUT_DATA_TAG) {
      dataBytes = bytes.subarray(header.dataStart, next);
    }
    cursor = next;
  }

  const nextCursor = defined ? end : cursor;
  if (!descriptor || !dataBytes) return { lut: null, nextCursor };
  const values = buildVoiLutValues(descriptor.entries, descriptor.bitsPerEntry, dataBytes);
  if (!values) return { lut: null, nextCursor };
  return { lut: { ...descriptor, values }, nextCursor };
}

/** Parses VOI LUT Sequence (0028,3010), returning first valid LUT or an explicit warning (#1686). */
export function parseVoiLutSequence(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  end: number | null,
  implicitVr: boolean,
  pixelRepresentation: number,
): { lut: DicomVoiLut | null; warning: string | null; nextCursor: number | null } {
  const limit = end ?? bytes.length;
  let cursor = start;
  let lut: DicomVoiLut | null = null;
  let foundSeqDelim = false;

  while (cursor + 8 <= limit) {
    const rawTag = view.getUint32(cursor, true);
    if (rawTag === SEQ_DELIM_TAG) {
      cursor += 8;
      foundSeqDelim = true;
      break;
    }
    if (rawTag !== ITEM_TAG) break;
    const len = view.getUint32(cursor + 4, true);
    const defined = len !== 0xffffffff;
    const itemEnd = defined ? cursor + 8 + len : limit;
    if (itemEnd > limit) break;
    const parsed = parseVoiLutItem(
      view,
      bytes,
      cursor + 8,
      itemEnd,
      implicitVr,
      defined,
      pixelRepresentation,
    );
    if (!lut && parsed.lut) lut = parsed.lut;
    cursor = parsed.nextCursor;
  }

  const nextCursor = end ?? (foundSeqDelim ? cursor : null);
  return { lut, warning: lut ? null : DICOM_VOI_LUT_WARNING, nextCursor };
}

function interpretPaddingTag(tag: DicomRawPaddingTag, pixelRepresentation: number): number {
  const isSigned = tag.vr === "SS" || (tag.vr !== "US" && pixelRepresentation === 1);
  if (isSigned && (tag.rawUint16 & 0x8000) !== 0) return tag.rawUint16 - 0x10000;
  return tag.rawUint16;
}

/** Resolves effective pixel padding exclusion range from (0028,0120) and (0028,0121) (#1687). */
export function resolvePixelPaddingRange(
  paddingValue: DicomRawPaddingTag | undefined,
  paddingRangeLimit: DicomRawPaddingTag | undefined,
  pixelRepresentation: number,
): DicomPaddingRange | null {
  if (!paddingValue) return null;
  const v0 = interpretPaddingTag(paddingValue, pixelRepresentation);
  if (!paddingRangeLimit) return { min: v0, max: v0 };
  const v1 = interpretPaddingTag(paddingRangeLimit, pixelRepresentation);
  return { min: Math.min(v0, v1), max: Math.max(v0, v1) };
}

/** Computes automatic Window Center/Width while excluding pixel padding values (#1687). */
export function computeAutoWindowExcludingPadding(
  frames: readonly DicomPixelArray[],
  slope: number,
  intercept: number,
  paddingRange: DicomPaddingRange | null,
): { center: number; width: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      const raw = frame[i] ?? 0;
      if (paddingRange && raw >= paddingRange.min && raw <= paddingRange.max) continue;
      const val = raw * slope + intercept;
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { center: 128, width: 256 };
  const range = max - min;
  return { center: (min + max) / 2, width: range > 0 ? range : 1 };
}

export interface DicomBaseWindow {
  windowCenter: number;
  windowWidth: number;
}

function clampByte(value: number, low: number, inv: number): number {
  const mapped = (value - low) * inv;
  if (mapped <= 0) return 0;
  if (mapped >= 255) return 255;
  return Math.round(mapped);
}

function remapDisplayChannel(
  displayByte: number,
  baseLow: number,
  baseWidth: number,
  targetCenter: number,
  targetWidth: number,
  targetLow: number,
  targetInv: number,
  invert: boolean,
  useSigmoid: boolean,
): number {
  const norm = invert ? 255 - displayByte : displayByte;
  const approxHu = baseLow + (norm / 255) * baseWidth;
  if (useSigmoid) return evaluateSigmoidWindow(approxHu, targetCenter, targetWidth, invert);
  const mapped = clampByte(approxHu, targetLow, targetInv);
  return invert ? 255 - mapped : mapped;
}

/**
 * Re-windows an 8-bit display-only RGBA frame relative to its baseline WC/WW so reapplying
 * the file's own window leaves pixels unchanged; clipped original units cannot be recovered (#1635).
 */
export function remapDisplayRgbaWindowLevel(
  source: Uint8ClampedArray,
  base: DicomBaseWindow,
  windowCenter: number,
  windowWidth: number,
  invert: boolean,
  useSigmoid: boolean,
): Uint8ClampedArray {
  const safeBaseWidth = Math.max(1e-6, base.windowWidth);
  const safeWidth = Math.max(1e-6, windowWidth);
  if (windowCenter === base.windowCenter && safeWidth === safeBaseWidth) {
    return new Uint8ClampedArray(source);
  }
  const baseLow = base.windowCenter - safeBaseWidth / 2;
  const targetLow = windowCenter - safeWidth / 2;
  const targetInv = 255 / safeWidth;
  const out = new Uint8ClampedArray(source.length);
  for (let i = 0; i < source.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      out[i + c] = remapDisplayChannel(
        source[i + c] ?? 0,
        baseLow,
        safeBaseWidth,
        windowCenter,
        safeWidth,
        targetLow,
        targetInv,
        invert,
        useSigmoid,
      );
    }
    out[i + 3] = source[i + 3] ?? 255;
  }
  return out;
}
