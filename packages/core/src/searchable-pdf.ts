import type { OcrPageInput, OcrPageResult, OcrProvider, OcrWordBox } from "./ocr.js";
import { writeSearchablePdfIncremental } from "./searchable-pdf-writer.js";

export interface WasmOcrRuntime {
  recognize(input: OcrPageInput, trainedDataUrls: string[]): Promise<OcrWordBox[]>;
  dispose?(): void;
}

export interface LazyWasmOcrProviderOptions {
  /** Base self-hosted asset path containing `ocr/*.traineddata` models. */
  assetsPath?: string;
  /** Language codes (e.g. `["eng", "kor"]`). Defaults to `["eng"]`. */
  languages?: string[];
  /** Optional custom runtime loader (defaults to rejecting until a WASM OCR package is wired). */
  loadRuntime: (config: {
    assetsPath: string;
    trainedDataUrls: string[];
  }) => Promise<WasmOcrRuntime>;
}

/**
 * Lazy-loading `OcrProvider` adapter backed by self-hosted `assetsPath` `.traineddata` models.
 * Avoids downloading heavy OCR binaries or language data until `recognizePage()` is first invoked.
 */
export class LazyWasmOcrProvider implements OcrProvider {
  readonly id = "lazy-wasm-ocr";
  private readonly assetsPath: string;
  private readonly languages: string[];
  private readonly loadRuntime: LazyWasmOcrProviderOptions["loadRuntime"];
  private runtimePromise: Promise<WasmOcrRuntime> | null = null;
  private resolvedRuntime: WasmOcrRuntime | null = null;
  private generation = 0;

  constructor(options: LazyWasmOcrProviderOptions) {
    this.assetsPath = (options.assetsPath ?? "/vellum-assets").replace(/\/+$/, "");
    this.languages = options.languages?.length ? [...options.languages] : ["eng"];
    this.loadRuntime = options.loadRuntime;
  }

  getTrainedDataUrls(languages: readonly string[] = this.languages): string[] {
    return languages.map((lang) => `${this.assetsPath}/ocr/${lang}.traineddata`);
  }

  async recognizePage(input: OcrPageInput): Promise<OcrPageResult> {
    const start = Date.now();
    const langs = input.languages?.length ? input.languages : this.languages;
    const trainedDataUrls = this.getTrainedDataUrls(langs);
    const gen = this.generation;
    if (!this.runtimePromise) {
      const loadGen = gen;
      const pending = this.loadRuntime({
        assetsPath: this.assetsPath,
        trainedDataUrls,
      }).then(
        (rt) => {
          if (loadGen !== this.generation) {
            rt.dispose?.();
            throw new Error("OCR provider was disposed during initialization.");
          }
          this.resolvedRuntime = rt;
          return rt;
        },
        (err: unknown) => {
          if (loadGen === this.generation && this.runtimePromise === pending) {
            this.runtimePromise = null;
          }
          throw err;
        },
      );
      this.runtimePromise = pending;
    }
    const runtime = await this.runtimePromise;
    if (gen !== this.generation) {
      throw new Error("OCR provider was disposed before recognition.");
    }
    const words = await runtime.recognize(input, trainedDataUrls);
    return {
      pageIndex: input.pageIndex,
      words,
      language: langs.join("+"),
      elapsedMs: Date.now() - start,
    };
  }

  dispose(): void {
    this.generation += 1;
    this.resolvedRuntime?.dispose?.();
    this.resolvedRuntime = null;
    this.runtimePromise = null;
  }
}

export function buildIdentityToUnicodeCmap(): string {
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <FFFF>",
    "endcodespacerange",
    "1 beginbfrange",
    "<0000> <FFFF> <0000>",
    "endbfrange",
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
}

export interface SearchablePdfOptions {
  /** Minimum word confidence in [0, 1] to burn into the text layer (default: 0.2). */
  minConfidence?: number;
}

function encodeUtf16BeHex(value: string): string {
  let hex = "";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function formatPdfTextOperand(text: string): string {
  return `<${encodeUtf16BeHex(text)}>`;
}

export interface OcrPageGeometry {
  cropBox: [number, number, number, number];
  rotation: 0 | 90 | 180 | 270;
}

function computeHorizontalScale(
  textLength: number,
  fontSizeNum: number,
  targetWidth: number,
): string {
  const naturalWidth = textLength * fontSizeNum;
  if (!Number.isFinite(targetWidth) || targetWidth <= 0 || naturalWidth <= 0) {
    return "100.00";
  }
  const rawTz = (targetWidth / naturalWidth) * 100;
  return Math.max(1, Math.min(2000, rawTz)).toFixed(2);
}

/**
 * Generates a PDF content stream that renders OCR words using Text Rendering Mode `3`
 * (`3 Tr` — invisible, selectable, and searchable via Type0 Identity-H `/F_OCR`).
 * Accounts for `/CropBox` and `/Rotate` when `geometry` is provided (#536), and scales
 * horizontal text width (`Tz`) to match each word's bounding box width (#1436).
 */
export function buildInvisibleOcrTextStream(
  words: readonly OcrWordBox[],
  pageWidth: number,
  pageHeight: number,
  options: SearchablePdfOptions = {},
  geometry?: OcrPageGeometry,
): string {
  const minConfidence = options.minConfidence ?? 0.2;
  const [cx0, cy0, cx1, cy1] = geometry?.cropBox ?? [0, 0, pageWidth, pageHeight];
  const cw = Math.max(1, cx1 - cx0);
  const ch = Math.max(1, cy1 - cy0);
  const rotation = geometry?.rotation ?? 0;
  const lines: string[] = [];
  for (const word of words) {
    const trimmed = word.text.trim();
    if (!trimmed) continue;
    if (
      word.confidence !== undefined &&
      (!Number.isFinite(word.confidence) || word.confidence < minConfidence)
    ) {
      continue;
    }
    const { left: l, top: t, width: w, height: h } = word.rect;
    let matrix: string;
    let x: number;
    let y: number;
    let rawFontSize: number;
    let targetWidth: number;
    if (rotation === 90) {
      matrix = "0 1 -1 0";
      x = cx0 + (t + h) * cw;
      y = cy0 + l * ch;
      rawFontSize = h * cw * 0.85;
      targetWidth = w * ch;
    } else if (rotation === 180) {
      matrix = "-1 0 0 -1";
      x = cx0 + (1 - l) * cw;
      y = cy0 + (t + h) * ch;
      rawFontSize = h * ch * 0.85;
      targetWidth = w * cw;
    } else if (rotation === 270) {
      matrix = "0 -1 1 0";
      x = cx0 + (1 - t - h) * cw;
      y = cy0 + (1 - l) * ch;
      rawFontSize = h * cw * 0.85;
      targetWidth = w * ch;
    } else {
      matrix = "1 0 0 1";
      x = cx0 + l * cw;
      y = cy0 + (1 - t - h) * ch;
      rawFontSize = h * ch * 0.85;
      targetWidth = w * cw;
    }
    const fontSizeNum = Math.max(4, Math.min(72, rawFontSize));
    const fontSize = fontSizeNum.toFixed(2);
    const tz = computeHorizontalScale(trimmed.length, fontSizeNum, targetWidth);
    lines.push(
      `BT /F_OCR ${fontSize} Tf ${tz} Tz 3 Tr ${matrix} ${x.toFixed(2)} ${y.toFixed(2)} Tm ${formatPdfTextOperand(trimmed)} Tj ET`,
    );
  }
  return lines.length === 0 ? "" : `q\n${lines.join("\n")}\nQ`;
}

/**
 * Burns `OcrPageResult` word boxes into a PDF as invisible searchable Unicode text (`3 Tr`)
 * via an incremental update, preserving existing page content and visual fidelity (#399).
 */
export function exportSearchablePdf(
  pdfBytes: Uint8Array,
  ocrPages: readonly OcrPageResult[],
  pageSizes: readonly { width: number; height: number }[],
  options: SearchablePdfOptions = {},
): Uint8Array {
  return writeSearchablePdfIncremental(pdfBytes, ocrPages, pageSizes, options);
}
