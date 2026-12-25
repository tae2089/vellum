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
      this.runtimePromise = this.loadRuntime({
        assetsPath: this.assetsPath,
        trainedDataUrls,
      }).then((rt) => {
        if (loadGen !== this.generation) {
          rt.dispose?.();
          throw new Error("OCR provider was disposed during initialization.");
        }
        this.resolvedRuntime = rt;
        return rt;
      });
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

/**
 * Generates a PDF content stream that renders OCR words using Text Rendering Mode `3`
 * (`3 Tr` — invisible, selectable, and searchable via Type0 Identity-H `/F_OCR`).
 */
export function buildInvisibleOcrTextStream(
  words: readonly OcrWordBox[],
  pageWidth: number,
  pageHeight: number,
  options: SearchablePdfOptions = {},
): string {
  const minConfidence = options.minConfidence ?? 0.2;
  const lines: string[] = [];
  for (const word of words) {
    const trimmed = word.text.trim();
    if (!trimmed) continue;
    if (word.confidence !== undefined && word.confidence < minConfidence) continue;
    const x = (word.rect.left * pageWidth).toFixed(2);
    const baselineY = ((1 - word.rect.top - word.rect.height) * pageHeight).toFixed(2);
    const fontSize = Math.max(4, Math.min(72, word.rect.height * pageHeight * 0.85)).toFixed(2);
    lines.push(
      `BT /F_OCR ${fontSize} Tf 3 Tr 1 0 0 1 ${x} ${baselineY} Tm ${formatPdfTextOperand(trimmed)} Tj ET`,
    );
  }
  return lines.join("\n");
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
