import { sniffImageMimeType } from "../image-mime.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { AdapterLoad } from "./adapter-load.js";

const imageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);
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
  private readonly loads = new AdapterLoad();
  private bitmap: ImageBitmap | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    return Boolean(imageMime(mimeType, fileName, bytes));
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const mimeType = imageMime(source.mimeType, source.fileName, source.bytes);
    const blob = new Blob([new Uint8Array(source.bytes)], { type: mimeType });
    const bitmap = await createImageBitmap(blob);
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
    };
    check.commit(
      () => {
        this.bitmap?.close();
        this.bitmap = bitmap;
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

    const cssWidth = Math.max(
      1,
      Math.round((swapped ? this.bitmap.height : this.bitmap.width) * options.scale),
    );
    const cssHeight = Math.max(
      1,
      Math.round((swapped ? this.bitmap.width : this.bitmap.height) * options.scale),
    );

    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    canvas.width = Math.max(1, Math.round(cssWidth * dpr));
    canvas.height = Math.max(1, Math.round(cssHeight * dpr));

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
  }
}
