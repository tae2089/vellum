import type {
  DocumentAdapter,
  DocumentInfo,
  EngineOptions,
  LoadedDocumentSource,
  RenderOptions,
} from "../types.js";
import { AdapterLoad } from "./adapter-load.js";

const IMAGE_MIME_PREFIXES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];

export class ImageDocumentAdapter implements DocumentAdapter {
  readonly id = "image";
  private readonly loads = new AdapterLoad();
  private bitmap: ImageBitmap | null = null;

  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean {
    const lowerMime = mimeType.toLowerCase();
    if (IMAGE_MIME_PREFIXES.some((prefix) => lowerMime.startsWith(prefix))) {
      return true;
    }
    const lowerName = fileName.toLowerCase();
    if (IMAGE_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
      return true;
    }
    // PNG magic bytes: 89 50 4E 47
    if (
      bytes.length >= 4 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47
    ) {
      return true;
    }
    // JPEG magic bytes: FF D8 FF
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return true;
    }
    return false;
  }

  async load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo> {
    const check = this.loads.begin(options);
    const copy = new Uint8Array(source.bytes.byteLength);
    copy.set(source.bytes);
    const blob = new Blob([copy], { type: source.mimeType || "image/png" });
    const bitmap = await createImageBitmap(blob);
    const info: DocumentInfo = {
      title: source.fileName || "Image Document",
      mimeType: source.mimeType || "image/png",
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
