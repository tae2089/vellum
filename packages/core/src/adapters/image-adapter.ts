import { documentWarnings } from "../document-warnings.js";
import { VellumError } from "../errors.js";
import { hasMultipleImageFrames, probeStreamingGifFrames } from "../image-frames.js";
import { sniffImageMimeType } from "../image-mime.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { AdapterLoad } from "./adapter-load.js";
import {
  applyCanvasRenderSize,
  checkImageHeaderBeforeDecode,
  MAX_RENDER_PIXELS,
  MAX_RENDER_SIDE_PX,
  resolveCanvasRenderSize,
} from "./canvas-limits.js";
import { checkStreamingImageHeader, computeDownsampleResize } from "./image-stream-header.js";
import { isStreamingRandomAccessSource } from "./office-media-loader.js";

export interface ImageAdapterOptions {
  allowDownsample?: boolean;
}

function throwImageHeaderError(
  headerCheck: Exclude<ReturnType<typeof checkImageHeaderBeforeDecode>, { ok: true }>,
): never {
  throw new VellumError("RENDER_FAILED", headerCheck.warning, {
    details: {
      ...(headerCheck.oversized ? { reason: IMAGE_TOO_LARGE } : {}),
      ...(headerCheck.width !== undefined ? { width: headerCheck.width } : {}),
      ...(headerCheck.height !== undefined ? { height: headerCheck.height } : {}),
      ...(headerCheck.pixels !== undefined ? { pixels: headerCheck.pixels } : {}),
    },
  });
}

async function resolveImageBlob(
  source: LoadedDocumentSource,
  streaming: boolean,
  mimeType: string,
  options: EngineOptions,
): Promise<Blob> {
  if (!streaming || !source.randomAccess) {
    return new Blob([new Uint8Array(source.bytes)], { type: mimeType });
  }
  if (source.randomAccess.blob) return source.randomAccess.blob;
  const maxBytes = options.maxDocumentBytes ?? 100 * 1024 * 1024;
  const bytes = await source.randomAccess.readAll({ maxBytes });
  return new Blob([new Uint8Array(bytes)], { type: mimeType });
}

const imageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);
/** `details.reason` that lets the viewer explain the limit instead of a generic failure. */
const IMAGE_TOO_LARGE = "IMAGE_TOO_LARGE";
const supported = new Set(imageTypes.values());

function imageMime(mimeType: string, fileName: string, bytes: Uint8Array): string {
  const detected = sniffImageMimeType(bytes);
  if (detected) return detected;
  const declared = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (supported.has(declared)) return declared;
  return imageTypes.get(fileName.slice(fileName.lastIndexOf(".")).toLowerCase()) ?? "";
}

export class ImageDocumentAdapter implements DocumentAdapter {
  readonly id = "image";
  readonly supportsRandomAccess = true;
  private readonly allowDownsample: boolean;
  private readonly loads = new AdapterLoad();
  private bitmap: ImageBitmap | null = null;
  private documentInfo?: DocumentInfo;

  constructor(options?: ImageAdapterOptions) {
    this.allowDownsample = Boolean(options?.allowDownsample);
  }

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    return Boolean(imageMime(mimeType, fileName, bytes));
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const mimeType = imageMime(source.mimeType, source.fileName, source.bytes);
    const streaming = isStreamingRandomAccessSource(source);
    const headerCheck = streaming
      ? await checkStreamingImageHeader(source.randomAccess, source.bytes, mimeType)
      : checkImageHeaderBeforeDecode(source.bytes);
    const shouldDownsample =
      !headerCheck.ok &&
      this.allowDownsample &&
      headerCheck.oversized &&
      headerCheck.width !== undefined &&
      headerCheck.height !== undefined;
    if (!headerCheck.ok && !shouldDownsample) throwImageHeaderError(headerCheck);
    const multipleFrames =
      streaming && mimeType === "image/gif"
        ? await probeStreamingGifFrames(source.randomAccess, check)
        : hasMultipleImageFrames(source.bytes);
    check();
    const blob = await resolveImageBlob(source, streaming, mimeType, options);
    const bitmap =
      shouldDownsample && headerCheck.width !== undefined && headerCheck.height !== undefined
        ? await createImageBitmap(blob, {
            ...computeDownsampleResize(headerCheck.width, headerCheck.height),
            resizeQuality: "medium",
          })
        : await createImageBitmap(blob);
    const decodedPixels = bitmap.width * bitmap.height;
    if (
      bitmap.width > MAX_RENDER_SIDE_PX ||
      bitmap.height > MAX_RENDER_SIDE_PX ||
      decodedPixels > MAX_RENDER_PIXELS
    ) {
      bitmap.close();
      throw new VellumError(
        "RENDER_FAILED",
        `Image dimensions (${bitmap.width}x${bitmap.height}, ${decodedPixels} pixels) exceed safety limits (max ${MAX_RENDER_SIDE_PX}px side, ${MAX_RENDER_PIXELS} pixels).`,
        {
          details: {
            reason: IMAGE_TOO_LARGE,
            width: bitmap.width,
            height: bitmap.height,
            pixels: decodedPixels,
          },
        },
      );
    }
    const warnings: string[] = [];
    if (shouldDownsample) warnings.push("Downsampled oversized image to fit memory budget.");
    if (multipleFrames) warnings.push(documentWarnings.imageFirstFrame);
    const info: DocumentInfo = {
      title: source.fileName || "Image Document",
      mimeType,
      pageCount: 1,
      pages: [
        {
          pageIndex: 0,
          width: bitmap.width,
          height: bitmap.height,
          rotation: 0,
        },
      ],
      outline: [],
      ...(warnings.length ? { warnings } : {}),
    };
    check.commit(
      () => {
        this.bitmap?.close();
        this.bitmap = bitmap;
        this.documentInfo = info;
      },
      () => bitmap.close(),
    );
    return info;
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: RenderOptions,
  ): Promise<void> {
    if (pageIndex !== 0 || !this.bitmap) {
      throw new Error(`Invalid image page index: ${pageIndex}`);
    }
    const dpr =
      options.devicePixelRatio ?? (typeof window !== "undefined" ? window.devicePixelRatio : 1);
    const rotation = options.rotation ?? 0;
    const swapped = rotation === 90 || rotation === 270;
    const renderSize = applyCanvasRenderSize(
      canvas,
      resolveCanvasRenderSize(
        this.bitmap.width,
        this.bitmap.height,
        options.scale,
        dpr,
        rotation,
        "image",
      ),
    );
    if (
      renderSize.warning &&
      this.documentInfo &&
      !this.documentInfo.warnings?.includes(renderSize.warning)
    ) {
      this.documentInfo.warnings = [...(this.documentInfo.warnings ?? []), renderSize.warning];
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    const drawW = swapped ? canvas.height : canvas.width;
    const drawH = swapped ? canvas.width : canvas.height;
    ctx.drawImage(this.bitmap, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  dispose(): void {
    this.loads.invalidate();
    if (this.bitmap) {
      this.bitmap.close();
      this.bitmap = null;
    }
    this.documentInfo = undefined;
  }
}
