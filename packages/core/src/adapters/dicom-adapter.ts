import { VellumError } from "../errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";

import {
  createEmptyPaletteLut,
  type DicomPaletteLut,
  type DicomPixelArray,
  extractDicomFrames,
  renderDicomFrameRgba,
  validateDicomPixelFormat,
} from "./dicom-pixel.js";

export interface DicomImageData {
  rows: number;
  columns: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
  samplesPerPixel: number;
  planarConfiguration: number;
  photometricInterpretation: string;
  numberOfFrames: number;
  windowCenter: number;
  windowWidth: number;
  rescaleSlope: number;
  rescaleIntercept: number;
  rawPixels: DicomPixelArray;
  frames: DicomPixelArray[];
  rgba: Uint8ClampedArray;
  palette?: DicomPaletteLut;
  warnings: string[];
}

import {
  DICOM_RLE_TS,
  type DicomTagEntry,
  extractDicomMetadataTags,
  extractEncapsulatedRlePixels,
} from "./dicom-rle.js";
import {
  applyDicomTag,
  type DicomState,
  IMPLICIT_VR_LE,
  parseDicomTagLength,
  skipUndefinedSequence,
} from "./dicom-tags.js";

export function isDicomPart10Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 132 &&
    bytes[128] === 0x44 &&
    bytes[129] === 0x49 &&
    bytes[130] === 0x43 &&
    bytes[131] === 0x4d
  );
}

function computeAutoWindow(
  frames: readonly DicomPixelArray[],
  slope: number,
  intercept: number,
): { center: number; width: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const frame of frames) {
    for (let i = 0; i < frame.length; i++) {
      const val = (frame[i] ?? 0) * slope + intercept;
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { center: 128, width: 256 };
  const range = max - min;
  return { center: (min + max) / 2, width: range > 0 ? range : 1 };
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
  > &
    Partial<Pick<DicomImageData, "bitsAllocated" | "planarConfiguration" | "palette">>,
  windowCenter: number,
  windowWidth: number,
): Uint8ClampedArray {
  return renderDicomFrameRgba(
    image.rawPixels,
    {
      rows: image.rows,
      columns: image.columns,
      bitsAllocated: image.bitsAllocated ?? 8,
      samplesPerPixel: image.samplesPerPixel,
      planarConfiguration: image.planarConfiguration ?? 0,
      photometricInterpretation: image.photometricInterpretation,
      rescaleSlope: image.rescaleSlope,
      rescaleIntercept: image.rescaleIntercept,
      ...(image.palette ? { palette: image.palette } : {}),
    },
    windowCenter,
    windowWidth,
  );
}

/** Reads the calibrated Hounsfield Unit (`HU = raw * slope + intercept`) at `(x, y)` on `frameIndex`. Returns `null` for color/multi-channel images (#489, #679). */
export function readDicomHounsfieldUnit(
  image: Pick<
    DicomImageData,
    "rows" | "columns" | "rawPixels" | "rescaleSlope" | "rescaleIntercept"
  > &
    Partial<Pick<DicomImageData, "samplesPerPixel" | "photometricInterpretation" | "frames">>,
  x: number,
  y: number,
  frameIndex = 0,
): number | null {
  if (image.samplesPerPixel !== undefined && image.samplesPerPixel !== 1) return null;
  if (
    image.photometricInterpretation !== undefined &&
    image.photometricInterpretation !== "MONOCHROME1" &&
    image.photometricInterpretation !== "MONOCHROME2"
  ) {
    return null;
  }
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= image.columns || py >= image.rows) return null;
  const frame =
    frameIndex > 0 && image.frames
      ? image.frames[frameIndex]
      : (image.frames?.[0] ?? image.rawPixels);
  if (!frame) return null;
  const raw = frame[py * image.columns + px];
  if (raw === undefined) return null;
  return raw * image.rescaleSlope + image.rescaleIntercept;
}

function scanDicomTags(bytes: Uint8Array, view: DataView, s: DicomState): void {
  let cursor = 132;
  while (cursor + 8 <= bytes.length) {
    const group = view.getUint16(cursor, true);
    const tag = (group << 16) | view.getUint16(cursor + 2, true);
    const implicitVr = group > 0x0002 && s.transferSyntax === IMPLICIT_VR_LE;
    const { length, dataStart } = parseDicomTagLength(view, bytes, cursor, implicitVr);
    if (length === 0xffffffff) {
      if (tag === 0x7fe00010) {
        if (s.transferSyntax === DICOM_RLE_TS) {
          s.pixelDataFound = true;
          s.pixelData = extractEncapsulatedRlePixels(
            bytes,
            view,
            dataStart,
            s.columns,
            s.rows,
            s.bitsAllocated,
            s.samplesPerPixel,
            s.numberOfFrames,
          );
          break;
        }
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
}

/** Parses DICOM Part 10 (Explicit & Implicit VR LE) tags with validation, color spaces, multi-frame & signed BitsStored. */
export function parseDicomPart10(bytes: Uint8Array): DicomImageData {
  if (!isDicomPart10Magic(bytes)) {
    throw new VellumError("DOCUMENT_OPEN_FAILED", "Invalid DICOM Part 10 magic header (DICM).");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const s: DicomState = {
    rows: 1,
    columns: 1,
    bitsAllocated: 8,
    bitsStored: null,
    highBit: null,
    pixelRepresentation: 0,
    samplesPerPixel: 1,
    planarConfiguration: 0,
    numberOfFrames: 1,
    photometric: "MONOCHROME2",
    transferSyntax: "",
    windowCenter: null,
    windowWidth: null,
    rescaleSlope: 1,
    rescaleIntercept: 0,
    pixelDataFound: false,
    pixelData: new Uint8Array(0),
    palette: createEmptyPaletteLut(),
  };
  scanDicomTags(bytes, view, s);
  validateDicomPixelFormat(s.photometric, s.planarConfiguration, s.palette);
  const bitsStored = s.bitsStored ?? s.bitsAllocated;
  const highBit = s.highBit ?? bitsStored - 1;
  const pixelMeta = {
    rows: s.rows,
    columns: s.columns,
    bitsAllocated: s.bitsAllocated,
    bitsStored,
    highBit,
    pixelRepresentation: s.pixelRepresentation,
    samplesPerPixel: s.samplesPerPixel,
    planarConfiguration: s.planarConfiguration,
    photometricInterpretation: s.photometric,
    rescaleSlope: s.rescaleSlope,
    rescaleIntercept: s.rescaleIntercept,
    palette: s.palette,
  };
  const frames = extractDicomFrames(s.pixelData, s.pixelDataFound, pixelMeta, s.numberOfFrames);
  const rawPixels = frames[0] ?? new Uint8Array(0);
  const autoWin =
    s.windowCenter === null || s.windowWidth === null
      ? computeAutoWindow(frames, s.rescaleSlope, s.rescaleIntercept)
      : { center: s.windowCenter, width: s.windowWidth };
  const windowCenter = s.windowCenter ?? autoWin.center;
  const windowWidth = s.windowWidth ?? autoWin.width;
  const warnings =
    s.numberOfFrames > 1
      ? [`DICOM contains ${s.numberOfFrames} frames (all exposed as pages).`]
      : [];
  return {
    ...pixelMeta,
    numberOfFrames: s.numberOfFrames,
    windowCenter,
    windowWidth,
    rawPixels,
    frames,
    rgba: renderDicomFrameRgba(rawPixels, pixelMeta, windowCenter, windowWidth),
    warnings,
  };
}

export class DicomDocumentAdapter implements DocumentAdapter {
  readonly id = "dicom";
  private image: DicomImageData | null = null;
  private metadataTags: DicomTagEntry[] = [];

  getMetadataTags(): DicomTagEntry[] {
    return [...this.metadataTags];
  }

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
    const safeWidth = Math.max(1e-6, windowWidth);
    this.image = {
      ...this.image,
      windowCenter,
      windowWidth: safeWidth,
      rgba: applyDicomWindowLevel(this.image, windowCenter, safeWidth),
    };
  }

  readHounsfieldUnit(x: number, y: number, frameIndex = 0): number | null {
    return this.image ? readDicomHounsfieldUnit(this.image, x, y, frameIndex) : null;
  }

  async load(source: LoadedDocumentSource, _options: EngineOptions): Promise<DocumentInfo> {
    this.image = parseDicomPart10(source.bytes);
    this.metadataTags = extractDicomMetadataTags(source.bytes);
    const pageCount = Math.max(1, this.image.numberOfFrames);
    const w = this.image.columns;
    const h = this.image.rows;
    return {
      title: source.fileName || "DICOM Study",
      mimeType: source.mimeType || "application/dicom",
      pageCount,
      pages: Array.from({ length: pageCount }, (_, i) => ({
        pageIndex: i,
        width: w,
        height: h,
        rotation: 0 as const,
      })),
      outline: [],
      ...(this.image.warnings.length > 0 ? { warnings: [...this.image.warnings] } : {}),
    };
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.image) return;
    const frameRaw = this.image.frames[pageIndex] ?? this.image.rawPixels;
    const rgba =
      pageIndex === 0
        ? this.image.rgba
        : applyDicomWindowLevel(
            { ...this.image, rawPixels: frameRaw },
            this.image.windowCenter,
            this.image.windowWidth,
          );
    const { columns: w, rows: h } = this.image;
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
    this.metadataTags = [];
  }
}
