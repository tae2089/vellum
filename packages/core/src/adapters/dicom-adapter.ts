import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

export interface DicomImageData {
  rows: number;
  columns: number;
  bitsAllocated: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  photometricInterpretation: string;
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  rawPixels: Uint8Array | Uint16Array | Int16Array;
  rgba: Uint8ClampedArray;
}

const asciiDecoder = new TextDecoder("ascii");
const LONG_VR_SET = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);
const SUPPORTED_TRANSFER_SYNTAXES = new Set(["", "1.2.840.10008.1.2", "1.2.840.10008.1.2.1"]);
const IMPLICIT_VR_LE = "1.2.840.10008.1.2";

export function isDicomPart10Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 132 &&
    bytes[128] === 0x44 &&
    bytes[129] === 0x49 &&
    bytes[130] === 0x43 &&
    bytes[131] === 0x4d
  );
}

function parseDicomTagLength(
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

function skipUndefinedSequence(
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

interface DicomState {
  rows: number;
  columns: number;
  bitsAllocated: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  photometric: string;
  transferSyntax: string;
  windowCenter: number | null;
  windowWidth: number | null;
  rescaleSlope: number;
  rescaleIntercept: number;
  pixelDataFound: boolean;
  pixelData: Uint8Array;
}

function applyDicomDecimalTag(s: DicomState, tag: number, sl: Uint8Array): void {
  if (tag === 0x00281050) s.windowCenter = parseDicomDecimal(sl, s.windowCenter ?? 0, true);
  else if (tag === 0x00281051)
    s.windowWidth = Math.max(1, parseDicomDecimal(sl, s.windowWidth ?? 1));
  else if (tag === 0x00281052) s.rescaleIntercept = parseDicomDecimal(sl, s.rescaleIntercept, true);
  else if (tag === 0x00281053) s.rescaleSlope = parseDicomDecimal(sl, s.rescaleSlope);
}

function applyDicomTag(
  s: DicomState,
  v: DataView,
  tag: number,
  ds: number,
  len: number,
  sl: Uint8Array,
): boolean {
  if (tag === 0x00020010) {
    s.transferSyntax = asciiDecoder.decode(sl).replace(/\0/g, "").trim();
    if (!SUPPORTED_TRANSFER_SYNTAXES.has(s.transferSyntax)) {
      throw new VellumError(
        "UNSUPPORTED_FORMAT",
        `Unsupported DICOM transfer syntax: ${s.transferSyntax}.`,
      );
    }
  } else if (tag === 0x00280004) s.photometric = asciiDecoder.decode(sl).replace(/\0/g, "").trim();
  else if (tag === 0x7fe00010) {
    s.pixelDataFound = true;
    s.pixelData = sl;
    return true;
  } else if (tag >= 0x00281050 && tag <= 0x00281053) applyDicomDecimalTag(s, tag, sl);
  else if (len >= 2) {
    if (tag === 0x00280002) s.samplesPerPixel = v.getUint16(ds, true);
    else if (tag === 0x00280010) s.rows = v.getUint16(ds, true);
    else if (tag === 0x00280011) s.columns = v.getUint16(ds, true);
    else if (tag === 0x00280100) s.bitsAllocated = v.getUint16(ds, true);
    else if (tag === 0x00280103) s.pixelRepresentation = v.getUint16(ds, true);
  }
  return false;
}

function extractRawPixels(s: DicomState): Uint8Array | Uint16Array | Int16Array {
  const count = s.rows * s.columns * s.samplesPerPixel;
  const bytesPerSample = Math.max(1, Math.ceil(s.bitsAllocated / 8));
  const requiredBytes = count * bytesPerSample;
  if (!s.pixelDataFound || s.pixelData.byteLength < requiredBytes) {
    throw new VellumError(
      "DOCUMENT_OPEN_FAILED",
      `DICOM pixel data is missing or truncated (${s.pixelData.byteLength} < ${requiredBytes} bytes).`,
    );
  }
  const pv = new DataView(s.pixelData.buffer, s.pixelData.byteOffset, s.pixelData.byteLength);
  if (s.bitsAllocated === 16) {
    if (s.pixelRepresentation === 1) {
      const out = new Int16Array(count);
      for (let i = 0; i < count; i++) out[i] = pv.getInt16(i * 2, true);
      return out;
    }
    const out = new Uint16Array(count);
    for (let i = 0; i < count; i++) out[i] = pv.getUint16(i * 2, true);
    return out;
  }
  const out = new Uint8Array(count);
  out.set(s.pixelData.subarray(0, count));
  return out;
}

function computeAutoWindow(
  rawPixels: Uint8Array | Uint16Array | Int16Array,
  slope: number,
  intercept: number,
): { center: number; width: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < rawPixels.length; i++) {
    const val = (rawPixels[i] ?? 0) * slope + intercept;
    if (val < min) min = val;
    if (val > max) max = val;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { center: 128, width: 256 };
  return { center: (min + max) / 2, width: Math.max(1, max - min) };
}

/**
 * Applies a 12/16-bit (or 8-bit) Window/Level LUT with rescale slope & intercept,
 * `MONOCHROME1` inversion, and 3-channel RGB support to produce an RGBA buffer.
 */
export function applyDicomWindowLevel(
  image: Pick<
    DicomImageData,
    | "rows"
    | "columns"
    | "rawPixels"
    | "rescaleSlope"
    | "rescaleIntercept"
    | "samplesPerPixel"
    | "photometricInterpretation"
  >,
  windowCenter: number,
  windowWidth: number,
): Uint8ClampedArray {
  const count = image.rows * image.columns;
  const rgba = new Uint8ClampedArray(count * 4);
  if (image.samplesPerPixel === 3 || image.photometricInterpretation === "RGB") {
    for (let i = 0; i < count; i++) {
      rgba[i * 4] = image.rawPixels[i * 3] ?? 0;
      rgba[i * 4 + 1] = image.rawPixels[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = image.rawPixels[i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  const safeWidth = Math.max(1, windowWidth);
  const low = windowCenter - safeWidth / 2;
  const invert = image.photometricInterpretation === "MONOCHROME1";
  for (let i = 0; i < count; i++) {
    const hu = (image.rawPixels[i] ?? 0) * image.rescaleSlope + image.rescaleIntercept;
    const norm = Math.max(0, Math.min(255, Math.round(((hu - low) / safeWidth) * 255)));
    const px = invert ? 255 - norm : norm;
    rgba.fill(px, i * 4, i * 4 + 3);
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

/** Reads the calibrated Hounsfield Unit (`HU = raw * slope + intercept`) at `(x, y)`. */
export function readDicomHounsfieldUnit(
  image: Pick<
    DicomImageData,
    "rows" | "columns" | "rawPixels" | "rescaleSlope" | "rescaleIntercept"
  >,
  x: number,
  y: number,
): number | null {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= image.columns || py >= image.rows) return null;
  const raw = image.rawPixels[py * image.columns + px];
  if (raw === undefined) return null;
  return raw * image.rescaleSlope + image.rescaleIntercept;
}

/** Parses DICOM Part 10 (Explicit & Implicit VR LE) tags with validation, MONOCHROME1 & RGB. */
export function parseDicomPart10(bytes: Uint8Array): DicomImageData {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s: DicomState = {
    rows: 1,
    columns: 1,
    bitsAllocated: 8,
    pixelRepresentation: 0,
    samplesPerPixel: 1,
    photometric: "MONOCHROME2",
    transferSyntax: "",
    windowCenter: null,
    windowWidth: null,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    pixelDataFound: false,
    pixelData: new Uint8Array(0),
  };
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const group = view.getUint16(cursor, true);
    const tag = (group << 16) | view.getUint16(cursor + 2, true);
    const implicitVr = group > 0x0002 && s.transferSyntax === IMPLICIT_VR_LE;
    const { length, dataStart } = parseDicomTagLength(view, bytes, cursor, implicitVr);
    if (length === 0xffffffff) {
      if (tag === 0x7fe00010) {
        throw new VellumError(
          "UNSUPPORTED_FORMAT",
          "Encapsulated/compressed DICOM pixel data is not supported.",
        );
      }
      cursor = skipUndefinedSequence(view, bytes, dataStart, implicitVr);
      continue;
    }
    if (dataStart + length > bytes.length) break;
    const sl = bytes.subarray(dataStart, dataStart + length);
    if (applyDicomTag(s, view, tag, dataStart, length, sl)) break;
    cursor = dataStart + length;
  }
  const rawPixels = extractRawPixels(s);
  const autoWin =
    s.windowCenter === null || s.windowWidth === null
      ? computeAutoWindow(rawPixels, s.rescaleSlope, s.rescaleIntercept)
      : { center: s.windowCenter, width: s.windowWidth };
  const windowCenter = s.windowCenter ?? autoWin.center;
  const windowWidth = s.windowWidth ?? autoWin.width;
  const meta = {
    rows: s.rows,
    columns: s.columns,
    bitsAllocated: s.bitsAllocated,
    pixelRepresentation: s.pixelRepresentation,
    samplesPerPixel: s.samplesPerPixel,
    photometricInterpretation: s.photometric,
    windowCenter,
    windowWidth,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
    rawPixels,
  };
  return { ...meta, rgba: applyDicomWindowLevel(meta, windowCenter, windowWidth) };
}

export class DicomDocumentAdapter implements DocumentAdapter {
  readonly id = "dicom";
  private image: DicomImageData | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    const lowerName = fileName.toLowerCase();
    return (
      lowerMime === "application/dicom" ||
      lowerName.endsWith(".dcm") ||
      lowerName.endsWith(".dicom") ||
      isDicomPart10Magic(bytes)
    );
  }

  getImageData(): DicomImageData | null {
    return this.image;
  }

  setWindowLevel(windowCenter: number, windowWidth: number): void {
    if (!this.image) return;
    const safeWidth = Math.max(1, windowWidth);
    this.image = {
      ...this.image,
      windowCenter,
      windowWidth: safeWidth,
      rgba: applyDicomWindowLevel(this.image, windowCenter, safeWidth),
    };
  }

  readHounsfieldUnit(x: number, y: number): number | null {
    return this.image ? readDicomHounsfieldUnit(this.image, x, y) : null;
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.image = parseDicomPart10(source.bytes);
    return {
      title: source.fileName || "DICOM Study",
      mimeType: source.mimeType || "application/dicom",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: this.image.columns, height: this.image.rows, rotation: 0 }],
      outline: [],
    };
  }

  async renderPage(
    _pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.image) return;
    const { columns: w, rows: h, rgba } = this.image;
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? h : w) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? w : h) * options.scale));
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const temp = document.createElement("canvas");
    temp.width = w;
    temp.height = h;
    const tctx = temp.getContext("2d");
    if (!tctx) return;
    const safeRgba = new Uint8ClampedArray(rgba);
    tctx.putImageData(new ImageData(safeRgba, w, h), 0, 0);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const drawW = w * options.scale * dpr;
    const drawH = h * options.scale * dpr;
    ctx.drawImage(temp, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  dispose(): void {
    this.image = null;
  }
}
