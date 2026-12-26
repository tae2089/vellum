import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { applyDicomLut16WithFallback } from "./binary-wasm-helpers.js";
import type { DicomFrameDecoderFn } from "./dicom-compressed.js";
import {
  type DicomImageData,
  isDicomPart10Magic,
  parseDicomPart10,
  parseDicomPart10Async,
} from "./dicom-parse.js";
import { renderDicomFrameRgba } from "./dicom-pixel.js";
import { type DicomTagEntry, extractDicomMetadataTags } from "./dicom-rle.js";

export { type DicomImageData, isDicomPart10Magic, parseDicomPart10, parseDicomPart10Async };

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
  return applyDicomLut16WithFallback(image.rawPixels, image, windowCenter, windowWidth, () =>
    renderDicomFrameRgba(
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
    ),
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

export class DicomDocumentAdapter implements DocumentAdapter {
  readonly id = "dicom";
  private image: DicomImageData | null = null;
  private metadataTags: DicomTagEntry[] = [];
  private customFrameDecoder?: DicomFrameDecoderFn;

  constructor(options?: { customFrameDecoder?: DicomFrameDecoderFn }) {
    if (options?.customFrameDecoder) this.customFrameDecoder = options.customFrameDecoder;
  }

  setCustomFrameDecoder(decoder: DicomFrameDecoderFn | undefined): void {
    if (decoder) this.customFrameDecoder = decoder;
    else delete this.customFrameDecoder;
  }

  /** Returns DICOM metadata tags, optionally filtered to specific tag keys like `(0008,0060)` or `00080060` (#919). */
  getMetadataTags(tagFilter?: readonly string[]): DicomTagEntry[] {
    if (tagFilter === undefined) return [...this.metadataTags];
    if (tagFilter.length === 0) return [];
    const norm = (t: string) => t.replace(/[(),\s]/g, "").toUpperCase();
    const allow = new Set(tagFilter.map(norm));
    return this.metadataTags.filter(
      (entry) => allow.has(norm(entry.tag)) || allow.has(entry.name.toUpperCase()),
    );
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
    this.image = await parseDicomPart10Async(source.bytes, this.customFrameDecoder);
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
    const predecoded = this.image.decodedRgbaFrames?.[pageIndex];
    const rgba =
      predecoded ??
      (pageIndex === 0
        ? this.image.rgba
        : applyDicomWindowLevel(
            { ...this.image, rawPixels: this.image.frames[pageIndex] ?? this.image.rawPixels },
            this.image.windowCenter,
            this.image.windowWidth,
          ));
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
