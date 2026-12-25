import { VellumError } from "../errors.js";
import { type DicomCompressedCodec, isCompressedDicomTransferSyntax } from "./dicom-compressed.js";
import type { DicomPaletteLut } from "./dicom-pixel.js";

const asciiDecoder = new TextDecoder("ascii");
const LONG_VR_SET = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);
const SUPPORTED_TRANSFER_SYNTAXES = new Set([
  "",
  "1.2.840.10008.1.2",
  "1.2.840.10008.1.2.1",
  "1.2.840.10008.1.2.5",
]);

export const IMPLICIT_VR_LE = "1.2.840.10008.1.2";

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
  palette: DicomPaletteLut;
  allowCompressed?: boolean;
  compressedCodec?: DicomCompressedCodec;
  compressedFrames?: Uint8Array[];
}

export function parseDicomTagLength(
  view: DataView,
  bytes: Uint8Array,
  cursor: number,
  implicitVr: boolean,
): { vr: string; length: number; dataStart: number } {
  if (implicitVr) {
    return { vr: "UN", length: view.getUint32(cursor + 4, true), dataStart: cursor + 8 };
  }
  const vr = asciiDecoder.decode(bytes.subarray(cursor + 4, cursor + 6));
  if (LONG_VR_SET.has(vr)) {
    return { vr, length: view.getUint32(cursor + 8, true), dataStart: cursor + 12 };
  }
  return { vr, length: view.getUint16(cursor + 6, true), dataStart: cursor + 8 };
}

export function skipUndefinedSequence(
  view: DataView,
  bytes: Uint8Array,
  start: number,
  implicitVr: boolean,
): number {
  let depth = 1;
  let cursor = start;
  while (cursor + 8 <= bytes.length && depth > 0) {
    const group = view.getUint16(cursor, true);
    const elem = view.getUint16(cursor + 2, true);
    if (group === 0xfffe && elem === 0xe0dd) {
      depth -= 1;
      cursor += 8;
      continue;
    }
    if (group === 0xfffe && (elem === 0xe000 || elem === 0xe00d)) {
      const len = view.getUint32(cursor + 4, true);
      cursor += len === 0xffffffff ? 8 : 8 + len;
      continue;
    }
    const { length, dataStart } = parseDicomTagLength(view, bytes, cursor, implicitVr);
    cursor = length === 0xffffffff ? dataStart : dataStart + length;
    if (length === 0xffffffff) depth += 1;
  }
  return cursor;
}

function parseDicomDecimal(raw: Uint8Array, fallback: number, allowZero = false): number {
  const first = asciiDecoder.decode(raw).trim().split("\\")[0] ?? "";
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
}

function applyDicomUint16Tag(s: DicomState, tag: number, val: number): void {
  if (tag === 0x00280002) s.samplesPerPixel = val;
  else if (tag === 0x00280006) s.planarConfiguration = val;
  else if (tag === 0x00280010) s.rows = val;
  else if (tag === 0x00280011) s.columns = val;
  else if (tag === 0x00280100) s.bitsAllocated = val;
  else if (tag === 0x00280101) s.bitsStored = val;
  else if (tag === 0x00280102) s.highBit = val;
  else if (tag === 0x00280103) s.pixelRepresentation = val;
}

export function applyDicomTag(
  s: DicomState,
  v: DataView,
  tag: number,
  ds: number,
  len: number,
  sl: Uint8Array,
): boolean {
  if (tag === 0x00020010) {
    s.transferSyntax = asciiDecoder.decode(sl).replace(/\0/g, "").trim();
    const allowed =
      SUPPORTED_TRANSFER_SYNTAXES.has(s.transferSyntax) ||
      (Boolean(s.allowCompressed) && isCompressedDicomTransferSyntax(s.transferSyntax));
    if (!allowed) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Unsupported DICOM transfer syntax: ${s.transferSyntax}.`,
      );
    }
  } else if (tag === 0x00280004) s.photometric = asciiDecoder.decode(sl).replace(/\0/g, "").trim();
  else if (tag === 0x00280008) {
    const parsed = Number.parseInt(asciiDecoder.decode(sl).replace(/\0/g, "").trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) s.numberOfFrames = parsed;
  } else if (tag === 0x7fe00010) {
    s.pixelDataFound = true;
    s.pixelData = sl;
    return true;
  } else if (applyPaletteTag(s, v, tag, ds, len, sl)) return false;
  else if (tag >= 0x00281050 && tag <= 0x00281053) applyDicomDecimalTag(s, tag, sl);
  else if (len >= 2) applyDicomUint16Tag(s, tag, v.getUint16(ds, true));
  return false;
}
