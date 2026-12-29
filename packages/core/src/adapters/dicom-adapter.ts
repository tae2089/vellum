import type { RandomAccessSource } from "../random-access-source.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { AdapterLoad } from "./adapter-load.js";
import { applyDicomLut16WithFallback } from "./binary-wasm-helpers.js";
import { type DicomFrameDecoderFn, decodeCompressedDicomFrame } from "./dicom-compressed.js";
import { compositeDicomOverlays, computeDicomDisplaySize } from "./dicom-overlay.js";
import {
  type DicomImageData,
  isDicomPart10Magic,
  parseDicomPart10,
  parseDicomPart10Async,
  parseDicomPart10WithSources,
} from "./dicom-parse.js";
import { renderDicomFrameRgba } from "./dicom-pixel.js";
import { type DicomTagEntry, extractDicomMetadataTags } from "./dicom-rle.js";
import {
  buildStreamDicomImage,
  type DicomStreamIndex,
  decodeDicomStreamFrame,
  getCachedDicomStreamFrame,
  indexDicomStream,
} from "./dicom-stream.js";
import {
  DICOM_DISPLAY_ONLY_WARNING,
  type DicomBaseWindow,
  remapDisplayRgbaWindowLevel,
} from "./dicom-voi-lut.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";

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
    Partial<
      Pick<
        DicomImageData,
        "bitsAllocated" | "planarConfiguration" | "palette" | "voiLut" | "voiLutFunction"
      >
    >,
  windowCenter: number,
  windowWidth: number,
): Uint8ClampedArray {
  const renderTs = () =>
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
        ...(image.voiLut ? { voiLut: image.voiLut } : {}),
        ...(image.voiLutFunction ? { voiLutFunction: image.voiLutFunction } : {}),
      },
      windowCenter,
      windowWidth,
    );
  // WASM 16-bit LUT only supports linear Window/Level; bypass for VOI LUT or SIGMOID (#1686).
  if (image.voiLut || image.voiLutFunction === "SIGMOID") return renderTs();
  return applyDicomLut16WithFallback(image.rawPixels, image, windowCenter, windowWidth, renderTs);
}

/** Reads the calibrated Hounsfield Unit (`HU = raw * slope + intercept`) at `(x, y)` on `frameIndex`. Returns `null` for color images or unparseable functional groups (#489, #679, #1683). */
export function readDicomHounsfieldUnit(
  image: Pick<
    DicomImageData,
    "rows" | "columns" | "rawPixels" | "rescaleSlope" | "rescaleIntercept"
  > &
    Partial<
      Pick<
        DicomImageData,
        | "samplesPerPixel"
        | "photometricInterpretation"
        | "frames"
        | "frameTransforms"
        | "huUnavailable"
      >
    >,
  x: number,
  y: number,
  frameIndex = 0,
): number | null {
  if (image.huUnavailable) return null;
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
  const tf = image.frameTransforms?.[frameIndex];
  const slope = tf?.rescaleSlope ?? image.rescaleSlope;
  const intercept = tf?.rescaleIntercept ?? image.rescaleIntercept;
  return raw * slope + intercept;
}

function resolveInMemoryFrameRgba(image: DicomImageData, pageIndex: number): Uint8ClampedArray {
  const predecoded = image.decodedRgbaFrames?.[pageIndex];
  if (predecoded) return predecoded;
  if (pageIndex === 0) return image.rgba;
  const tf = image.frameTransforms?.[pageIndex];
  return compositeDicomOverlays(
    applyDicomWindowLevel(
      {
        ...image,
        rawPixels: image.frames[pageIndex] ?? image.rawPixels,
        ...(tf ? { rescaleSlope: tf.rescaleSlope, rescaleIntercept: tf.rescaleIntercept } : {}),
      },
      tf?.windowCenter ?? image.windowCenter,
      tf?.windowWidth ?? image.windowWidth,
    ),
    image.columns,
    image.rows,
    image.overlays,
  );
}

function toDicomDocumentInfo(source: LoadedDocumentSource, image: DicomImageData): DocumentInfo {
  const pageCount = Math.max(1, image.numberOfFrames);
  const { width: w, height: h } = computeDicomDisplaySize(image);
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
    ...(image.warnings.length > 0 ? { warnings: [...image.warnings] } : {}),
  };
}

export class DicomDocumentAdapter implements DocumentAdapter {
  readonly id = "dicom";
  readonly supportsRandomAccess = true;
  private readonly loads = new AdapterLoad();
  private image: DicomImageData | null = null;
  private streamSource: RandomAccessSource | null = null;
  private streamIndex: DicomStreamIndex | null = null;
  private readonly streamFrameCache = new Map<number, Uint8ClampedArray>();
  private sourceDecodedRgbaFrames: Uint8ClampedArray[] | null = null;
  private baseCompressedWindows: DicomBaseWindow[] | null = null;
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

  /**
   * Adjusts Window Center/Width. For compressed display-only images (`displayOnlyPixels: true`),
   * re-windows relative to the file's original WC/WW so reapplying the same values leaves pixels
   * unchanged; clipped/quantized original modality units cannot be recovered (#1635).
   */
  setWindowLevel(windowCenter: number, windowWidth: number): void {
    if (!this.image) return;
    const safeWidth = Math.max(1e-6, windowWidth);
    const frameTransforms = this.image.frameTransforms?.map((tf) => ({
      ...tf,
      windowCenter,
      windowWidth: safeWidth,
    }));
    if (this.sourceDecodedRgbaFrames && this.sourceDecodedRgbaFrames.length > 0) {
      const invert = this.image.photometricInterpretation === "MONOCHROME1";
      const useSigmoid = this.image.voiLutFunction === "SIGMOID";
      const remapped = this.sourceDecodedRgbaFrames.map((frame, i) => {
        const base = this.baseCompressedWindows?.[i] ??
          this.baseCompressedWindows?.[0] ?? {
            windowCenter: this.image?.windowCenter ?? 128,
            windowWidth: this.image?.windowWidth ?? 256,
          };
        const windowed = remapDisplayRgbaWindowLevel(
          frame,
          base,
          windowCenter,
          safeWidth,
          invert,
          useSigmoid,
        );
        return compositeDicomOverlays(
          windowed,
          this.image?.columns ?? 1,
          this.image?.rows ?? 1,
          this.image?.overlays,
        );
      });
      const warnings = this.image.warnings.includes(DICOM_DISPLAY_ONLY_WARNING)
        ? this.image.warnings
        : [...this.image.warnings, DICOM_DISPLAY_ONLY_WARNING];
      this.image = {
        ...this.image,
        windowCenter,
        windowWidth: safeWidth,
        ...(frameTransforms ? { frameTransforms } : {}),
        decodedRgbaFrames: remapped,
        rgba: remapped[0] ?? this.image.rgba,
        warnings,
      };
      return;
    }
    const { voiLut: _ignoredVoiLut, ...withoutVoiLut } = this.image;
    const rendered = applyDicomWindowLevel(withoutVoiLut, windowCenter, safeWidth);
    this.image = {
      ...withoutVoiLut,
      windowCenter,
      windowWidth: safeWidth,
      ...(frameTransforms ? { frameTransforms } : {}),
      rgba: compositeDicomOverlays(
        rendered,
        this.image.columns,
        this.image.rows,
        this.image.overlays,
      ),
    };
  }

  readHounsfieldUnit(x: number, y: number, frameIndex = 0): number | null {
    return this.image ? readDicomHounsfieldUnit(this.image, x, y, frameIndex) : null;
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const decode = this.customFrameDecoder ?? decodeCompressedDicomFrame;
    if (isStreamingRandomAccessSource(source)) {
      const idx = await indexDicomStream(source.randomAccess);
      check();
      const frame0 = await decodeDicomStreamFrame(source.randomAccess, idx, 0, decode);
      check();
      const image = buildStreamDicomImage(idx, frame0);
      check.commit(() => {
        this.streamFrameCache.clear();
        this.streamFrameCache.set(0, frame0);
        this.streamSource = source.randomAccess;
        this.streamIndex = idx;
        this.sourceDecodedRgbaFrames = null;
        this.baseCompressedWindows = null;
        this.metadataTags = [];
        this.image = image;
      });
      return toDicomDocumentInfo(source, image);
    }
    const { image, rawDecodedRgbaFrames } = await parseDicomPart10WithSources(
      source.bytes,
      (frame, codec) => {
        check();
        return decode(frame, codec);
      },
    );
    check();
    const metadataTags = extractDicomMetadataTags(source.bytes);
    check.commit(() => {
      this.streamFrameCache.clear();
      this.streamSource = null;
      this.streamIndex = null;
      this.sourceDecodedRgbaFrames = rawDecodedRgbaFrames;
      this.baseCompressedWindows = rawDecodedRgbaFrames
        ? (image.frameTransforms?.map((tf) => ({
            windowCenter: tf.windowCenter,
            windowWidth: tf.windowWidth,
          })) ?? [{ windowCenter: image.windowCenter, windowWidth: image.windowWidth }])
        : null;
      this.metadataTags = metadataTags;
      this.image = image;
    });
    return toDicomDocumentInfo(source, image);
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (!this.image) return;
    const rgba =
      this.streamSource && this.streamIndex
        ? await getCachedDicomStreamFrame(
            this.streamSource,
            this.streamIndex,
            this.streamFrameCache,
            pageIndex,
            this.customFrameDecoder ?? decodeCompressedDicomFrame,
          )
        : resolveInMemoryFrameRgba(this.image, pageIndex);
    const { columns: w, rows: h } = this.image;
    const { width: displayW, height: displayH } = computeDicomDisplaySize(this.image);
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = (((options.rotation ?? 0) % 360) + 360) % 360;
    const swap = rotation === 90 || rotation === 270;
    const cssW = Math.max(1, Math.round((swap ? displayH : displayW) * options.scale));
    const cssH = Math.max(1, Math.round((swap ? displayW : displayH) * options.scale));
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
    const drawW = displayW * options.scale * dpr;
    const drawH = displayH * options.scale * dpr;
    ctx.drawImage(temp, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  dispose(): void {
    this.loads.invalidate();
    this.image = null;
    this.streamSource = null;
    this.streamIndex = null;
    this.streamFrameCache.clear();
    this.sourceDecodedRgbaFrames = null;
    this.baseCompressedWindows = null;
    this.metadataTags = [];
  }
}
