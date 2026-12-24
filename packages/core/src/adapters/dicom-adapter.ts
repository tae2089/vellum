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
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  rawPixels: Uint8Array | Uint16Array | Int16Array;
  rgba: Uint8ClampedArray;
}

const asciiDecoder = new TextDecoder("ascii");
const LONG_VR_SET = new Set(["OB", "OD", "OF", "OL", "OW", "SQ", "UC", "UN", "UR", "UT"]);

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
): { vr: string; length: number; dataStart: number } {
  const vr = asciiDecoder.decode(bytes.subarray(cursor + 4, cursor + 6));
  if (LONG_VR_SET.has(vr)) {
    return { vr, length: view.getUint32(cursor + 8, true), dataStart: cursor + 12 };
  }
  return { vr, length: view.getUint16(cursor + 6, true), dataStart: cursor + 8 };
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
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  pixelData: Uint8Array;
}

function applyDicomTag(
  s: DicomState,
  v: DataView,
  tag: number,
  ds: number,
  len: number,
  sl: Uint8Array,
): boolean {
  if (tag === 0x00280010 && len >= 2) s.rows = v.getUint16(ds, true);
  else if (tag === 0x00280011 && len >= 2) s.columns = v.getUint16(ds, true);
  else if (tag === 0x00280100 && len >= 2) s.bitsAllocated = v.getUint16(ds, true);
  else if (tag === 0x00280103 && len >= 2) s.pixelRepresentation = v.getUint16(ds, true);
  else if (tag === 0x00281050) s.windowCenter = parseDicomDecimal(sl, s.windowCenter, true);
  else if (tag === 0x00281051)
    s.windowWidth = Math.max(1, parseDicomDecimal(sl, s.windowWidth, false));
  else if (tag === 0x00281052) s.rescaleIntercept = parseDicomDecimal(sl, s.rescaleIntercept, true);
  else if (tag === 0x00281053) s.rescaleSlope = parseDicomDecimal(sl, s.rescaleSlope, false);
  else if (tag === 0x7fe00010) {
    s.pixelData = sl;
    return true;
  }
  return false;
}

function extractRawPixels(s: DicomState): Uint8Array | Uint16Array | Int16Array {
  const count = s.rows * s.columns;
  const pv = new DataView(s.pixelData.buffer, s.pixelData.byteOffset, s.pixelData.byteLength);
  if (s.bitsAllocated === 16) {
    if (s.pixelRepresentation === 1) {
      const out = new Int16Array(count);
      for (let i = 0; i < count && i * 2 + 1 < s.pixelData.length; i++) {
        out[i] = pv.getInt16(i * 2, true);
      }
      return out;
    }
    const out = new Uint16Array(count);
    for (let i = 0; i < count && i * 2 + 1 < s.pixelData.length; i++) {
      out[i] = pv.getUint16(i * 2, true);
    }
    return out;
  }
  const out = new Uint8Array(count);
  out.set(s.pixelData.subarray(0, count));
  return out;
}

/**
 * Applies a 12/16-bit (or 8-bit) Window/Level LUT with rescale slope & intercept
 * to produce a displayable RGBA buffer.
 */
export function applyDicomWindowLevel(
  image: Pick<
    DicomImageData,
    "rows" | "columns" | "rawPixels" | "rescaleSlope" | "rescaleIntercept"
  >,
  windowCenter: number,
  windowWidth: number,
): Uint8ClampedArray {
  const safeWidth = Math.max(1, windowWidth);
  const low = windowCenter - safeWidth / 2;
  const count = image.rows * image.columns;
  const rgba = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    const raw = image.rawPixels[i] ?? 0;
    const hu = raw * image.rescaleSlope + image.rescaleIntercept;
    const norm = Math.max(0, Math.min(255, Math.round(((hu - low) / safeWidth) * 255)));
    rgba[i * 4] = norm;
    rgba[i * 4 + 1] = norm;
    rgba[i * 4 + 2] = norm;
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

/** Parses DICOM Part 10 Explicit VR Little Endian tags with 8/12/16-bit Window/Level & HU. */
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
    windowCenter: 128,
    windowWidth: 256,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    pixelData: new Uint8Array(0),
  };
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const tag = (view.getUint16(cursor, true) << 16) | view.getUint16(cursor + 2, true);
    const { length, dataStart } = parseDicomTagLength(view, bytes, cursor);
    if (length === 0xffffffff || dataStart + length > bytes.length) break;
    if (
      applyDicomTag(s, view, tag, dataStart, length, bytes.subarray(dataStart, dataStart + length))
    )
      break;
    cursor = dataStart + length;
  }
  const rawPixels = extractRawPixels(s);
  const base = {
    rows: s.rows,
    columns: s.columns,
    rawPixels,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
  };
  return {
    rows: s.rows,
    columns: s.columns,
    bitsAllocated: s.bitsAllocated,
    pixelRepresentation: s.pixelRepresentation,
    windowCenter: s.windowCenter,
    windowWidth: s.windowWidth,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
    rawPixels,
    rgba: applyDicomWindowLevel(base, s.windowCenter, s.windowWidth),
  };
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
    const cssW = Math.max(1, Math.round(w * options.scale));
    const cssH = Math.max(1, Math.round(h * options.scale));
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
    const safeRgba = new Uint8ClampedArray(rgba.byteLength);
    safeRgba.set(rgba);
    tctx.putImageData(new ImageData(safeRgba, w, h), 0, 0);
    ctx.drawImage(temp, 0, 0, canvas.width, canvas.height);
  }

  dispose(): void {
    this.image = null;
  }
}
