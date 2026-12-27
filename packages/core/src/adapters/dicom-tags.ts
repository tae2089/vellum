import { VellumError } from "../errors.js";
import { type DicomCompressedCodec, isCompressedDicomTransferSyntax } from "./dicom-compressed.js";
import type { DicomFrameTransform } from "./dicom-functional-groups.js";
import type { DicomOverlayDraft } from "./dicom-overlay.js";
import type { DicomPaletteLut } from "./dicom-pixel.js";
import type { DicomRawPaddingTag, DicomVoiLut } from "./dicom-voi-lut.js";

const asciiDecoder = new TextDecoder("ascii");
const LONG_VR_SET = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);
const SUPPORTED_TRANSFER_SYNTAXES = new Set([
  "",
  "1.2.840.10008.1.2",
  "1.2.840.10008.1.2.1",
  "1.2.840.10008.1.2.5",
]);

export const IMPLICIT_VR_LE = "1.2.840.10008.1.2";
/** Max raw byte length decoded for a single DICOM display tag value (#1296). */
export const MAX_DICOM_TAG_DISPLAY_BYTES = 1024;

export interface DicomState {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number | null;
  highBit: number | null;
  pixelRepresentation: number;
  samplesPerPixel: number;
  planarConfiguration: number;
  numberOfFrames: number;
  photometric: string;
  transferSyntax: string;
  windowCenter: number | null;
  windowWidth: number | null;
  rescaleSlope: number;
  rescaleIntercept: number;
  pixelDataFound: boolean;
  pixelData: Uint8Array;
  partialMetadata?: boolean;
  extraFrames?: boolean;
  palette: DicomPaletteLut;
  allowCompressed?: boolean;
  compressedCodec?: DicomCompressedCodec;
  compressedFrames?: Uint8Array[];
  sharedTransform?: DicomFrameTransform;
  perFrameTransforms?: DicomFrameTransform[];
  functionalGroupError?: boolean;
  pixelSpacingText?: string;
  pixelAspectRatioText?: string;
  pixelPaddingValue?: DicomRawPaddingTag;
  pixelPaddingRangeLimit?: DicomRawPaddingTag;
  voiLutFunctionText?: string;
  voiLut?: DicomVoiLut;
  voiLutWarning?: string;
  overlayDrafts?: Map<number, DicomOverlayDraft>;
}

/** Checks if a UTF-16 code unit is DICOM trailing/leading padding (NUL or ASCII whitespace). */
function isDicomPaddingCode(code: number): boolean {
  return code === 0 || code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

/** Trims leading and trailing NUL/whitespace padding in strict O(n) time without regex (#1296). */
export function trimDicomTagText(input: string, onStep?: () => void): string {
  let end = input.length;
  while (end > 0) {
    onStep?.();
    if (isDicomPaddingCode(input.charCodeAt(end - 1))) end -= 1;
    else break;
  }
  let start = 0;
  while (start < end) {
    onStep?.();
    if (isDicomPaddingCode(input.charCodeAt(start))) start += 1;
    else break;
  }
  return start === 0 && end === input.length ? input : input.slice(start, end);
}

/** Avoids cutting inside a multi-byte UTF-8 sequence when truncating at `maxBytes`. */
export function sliceUtf8Prefix(raw: Uint8Array, maxBytes: number): Uint8Array {
  if (raw.byteLength <= maxBytes) return raw;
  let end = maxBytes;
  let cont = 0;
  while (end > 0 && cont < 3 && ((raw[end - 1] ?? 0) & 0xc0) === 0x80) {
    end -= 1;
    cont += 1;
  }
  const last = end > 0 ? (raw[end - 1] ?? 0) : 0;
  if (cont > 0 && last >= 0xc0) {
    const needed = last >= 0xf0 ? 4 : last >= 0xe0 ? 3 : 2;
    if (cont + 1 < needed) return raw.subarray(0, end - 1);
    return raw.subarray(0, maxBytes);
  }
  if (end > 0 && last >= 0xc0) return raw.subarray(0, end - 1);
  return raw.subarray(0, maxBytes);
}

/** Caps raw byte length BEFORE calling TextDecoder so huge tags never stall decoding (#1296). */
export function decodeBoundedDicomText(
  raw: Uint8Array,
  maxBytes = MAX_DICOM_TAG_DISPLAY_BYTES,
): { text: string; truncated: boolean } {
  const truncated = raw.byteLength > maxBytes;
  const target = truncated ? sliceUtf8Prefix(raw, maxBytes) : raw;
  return { text: asciiDecoder.decode(target), truncated };
}

export function parseDicomTagLength(
  view: DataView,
  bytes: Uint8Array,
  cursor: number,
  implicitVr: boolean,
): { vr: string; length: number; dataStart: number } | null {
  const vr = implicitVr ? "UN" : asciiDecoder.decode(bytes.subarray(cursor + 4, cursor + 6));
  const longVr = !implicitVr && LONG_VR_SET.has(vr);
  const dataStart = cursor + (longVr ? 12 : 8);
  if (dataStart > bytes.length) return null;
  const length =
    implicitVr || longVr
      ? view.getUint32(dataStart - 4, true)
      : view.getUint16(dataStart - 2, true);
  if (length !== 0xffffffff && dataStart + length > bytes.length) return null;
  return { vr, length, dataStart };
}

/**
 * Skips an undefined-length DICOM sequence. Uses a VR-mode stack so undefined-length
 * `UN` sequences (and nested `UN` sequences inside Explicit VR) parse with Implicit VR
 * per DICOM PS3.5 Section 6.2.2 (#1684).
 */
function skipItemOrDelimiter(view: DataView, cursor: number, tag: number): number {
  if (tag === 0xe00dfffe) return cursor + 8;
  const len = view.getUint32(cursor + 4, true);
  return len === 0xffffffff ? cursor + 8 : cursor + 8 + len;
}

export function skipUndefinedSequence(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  implicitVr: boolean,
): number | null {
  const modeStack: boolean[] = [implicitVr];
  let cursor = start;
  while (cursor + 8 <= bytes.length && modeStack.length > 0) {
    const tag = view.getUint32(cursor, true);
    if (tag === 0xe0ddfffe) {
      modeStack.pop();
      cursor += 8;
      continue;
    }
    if (tag === 0xe000fffe || tag === 0xe00dfffe) {
      cursor = skipItemOrDelimiter(view, cursor, tag);
      continue;
    }
    const currentImplicit = modeStack.at(-1) ?? implicitVr;
    const header = parseDicomTagLength(view, bytes, cursor, currentImplicit);
    if (!header) return null;
    cursor = header.length === 0xffffffff ? header.dataStart : header.dataStart + header.length;
    if (header.length === 0xffffffff) modeStack.push(currentImplicit || header.vr === "UN");
  }
  return modeStack.length === 0 ? cursor : null;
}

function parseDicomDecimal(raw: Uint8Array, fallback: number, allowZero = false): number {
  const first = trimDicomTagText(decodeBoundedDicomText(raw).text).split("\\")[0] ?? "";
  const parsed = Number.parseFloat(first);
  if (!Number.isFinite(parsed)) return fallback;
  if (!allowZero && parsed === 0) return fallback;
  return parsed;
}

function readPaletteDescriptor(v: DataView, ds: number, len: number): [number, number, number] {
  if (len < 6) return [0, 0, 8];
  return [v.getUint16(ds, true), v.getUint16(ds + 2, true), v.getUint16(ds + 4, true)];
}

function applyPaletteTag(
  s: DicomState,
  v: DataView,
  tag: number,
  ds: number,
  len: number,
  sl: Uint8Array,
): boolean {
  if (tag === 0x00281101) s.palette.redDesc = readPaletteDescriptor(v, ds, len);
  else if (tag === 0x00281102) s.palette.greenDesc = readPaletteDescriptor(v, ds, len);
  else if (tag === 0x00281103) s.palette.blueDesc = readPaletteDescriptor(v, ds, len);
  else if (tag === 0x00281201) s.palette.redData = sl;
  else if (tag === 0x00281202) s.palette.greenData = sl;
  else if (tag === 0x00281203) s.palette.blueData = sl;
  else return false;
  return true;
}

function applyDicomDecimalTag(s: DicomState, tag: number, sl: Uint8Array): void {
  if (tag === 0x00281050) s.windowCenter = parseDicomDecimal(sl, s.windowCenter ?? 0, true);
  else if (tag === 0x00281051)
    s.windowWidth = Math.max(1, parseDicomDecimal(sl, s.windowWidth ?? 1));
  else if (tag === 0x00281052) s.rescaleIntercept = parseDicomDecimal(sl, s.rescaleIntercept, true);
  else if (tag === 0x00281053) s.rescaleSlope = parseDicomDecimal(sl, s.rescaleSlope);
  else if (tag === 0x00281056) {
    s.voiLutFunctionText = trimDicomTagText(decodeBoundedDicomText(sl).text);
  }
}

function applyDicomUint16Tag(s: DicomState, tag: number, val: number, vr: string): void {
  if (tag === 0x00280002) s.samplesPerPixel = val;
  else if (tag === 0x00280006) s.planarConfiguration = val;
  else if (tag === 0x00280010) s.rows = val;
  else if (tag === 0x00280011) s.columns = val;
  else if (tag === 0x00280100) s.bitsAllocated = val;
  else if (tag === 0x00280101) s.bitsStored = val;
  else if (tag === 0x00280102) s.highBit = val;
  else if (tag === 0x00280103) s.pixelRepresentation = val;
  else if (tag === 0x00280120) s.pixelPaddingValue = { rawUint16: val, vr };
  else if (tag === 0x00280121) s.pixelPaddingRangeLimit = { rawUint16: val, vr };
}

export function applyDicomTag(
  s: DicomState,
  v: DataView,
  tag: number,
  ds: number,
  len: number,
  sl: Uint8Array,
  vr = "UN",
): void {
  if (tag === 0x00020010) {
    s.transferSyntax = trimDicomTagText(decodeBoundedDicomText(sl).text);
    const allowed =
      SUPPORTED_TRANSFER_SYNTAXES.has(s.transferSyntax) ||
      (Boolean(s.allowCompressed) && isCompressedDicomTransferSyntax(s.transferSyntax));
    if (!allowed) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Unsupported DICOM transfer syntax: ${s.transferSyntax}.`,
      );
    }
  } else if (tag === 0x00280004) s.photometric = trimDicomTagText(decodeBoundedDicomText(sl).text);
  else if (tag === 0x00280008) {
    const parsed = Number.parseInt(trimDicomTagText(decodeBoundedDicomText(sl).text), 10);
    if (Number.isFinite(parsed) && parsed > 0) s.numberOfFrames = parsed;
  } else if (tag === 0x00280030) {
    s.pixelSpacingText = trimDicomTagText(decodeBoundedDicomText(sl).text);
  } else if (tag === 0x00280034) {
    s.pixelAspectRatioText = trimDicomTagText(decodeBoundedDicomText(sl).text);
  } else if (tag === 0x7fe00010) {
    s.pixelDataFound = true;
    s.pixelData = sl;
  } else if (applyPaletteTag(s, v, tag, ds, len, sl)) return;
  else if (tag >= 0x00281050 && tag <= 0x00281056) applyDicomDecimalTag(s, tag, sl);
  else if (len >= 2) applyDicomUint16Tag(s, tag, v.getUint16(ds, true), vr);
}
