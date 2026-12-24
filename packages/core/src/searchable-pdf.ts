import type { OcrPageInput, OcrPageResult, OcrProvider, OcrWordBox } from "./ocr.js";
import { concatBytes } from "./pdf-crypto.js";
import { parseIndirectObjects } from "./pdf-object-parser.js";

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
    if (!this.runtimePromise) {
      this.runtimePromise = this.loadRuntime({
        assetsPath: this.assetsPath,
        trainedDataUrls,
      }).then((rt) => {
        this.resolvedRuntime = rt;
        return rt;
      });
    }
    const runtime = await this.runtimePromise;
    const words = await runtime.recognize(input, trainedDataUrls);
    return {
      pageIndex: input.pageIndex,
      words,
      language: langs.join("+"),
      elapsedMs: Date.now() - start,
    };
  }

  dispose(): void {
    this.resolvedRuntime?.dispose?.();
    this.resolvedRuntime = null;
    this.runtimePromise = null;
  }
}

export interface SearchablePdfOptions {
  /** Minimum word confidence in [0, 1] to burn into the text layer (default: 0.2). */
  minConfidence?: number;
}

const ASCII_ENCODER = new TextEncoder();

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function escapePdfLiteral(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function encodeUtf16BeHex(value: string): string {
  let hex = "FEFF";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return hex;
}

function formatPdfTextOperand(text: string): string {
  return isAscii(text) ? `(${escapePdfLiteral(text)})` : `<${encodeUtf16BeHex(text)}>`;
}

/**
 * Generates a PDF content stream that renders OCR words using Text Rendering Mode `3`
 * (`3 Tr` — invisible, selectable, and searchable without altering visual pixels).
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
      `BT /F1 ${fontSize} Tf 3 Tr 1 0 0 1 ${x} ${baselineY} Tm ${formatPdfTextOperand(trimmed)} Tj ET`,
    );
  }
  return lines.join("\n");
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function findPageObjectMeta(latin1: string): Array<{ objNum: number; dictBody: string }> {
  const out: Array<{ objNum: number; dictBody: string }> = [];
  const objRe = /(\d+)\s+\d+\s+obj\s*([\s\S]*?)endobj/g;
  for (const match of latin1.matchAll(objRe)) {
    const objNum = Number.parseInt(match[1] ?? "0", 10);
    const body = match[2] ?? "";
    if (objNum > 0 && /\/Type\s*\/Page\b(?!s)/.test(body)) {
      out.push({ objNum, dictBody: body.trim() });
    }
  }
  return out;
}

function attachOcrOverlayToPageDict(
  dictBody: string,
  ocrStreamObjNum: number,
  fontObjNum: number,
): string {
  let updated = dictBody;
  if (/\/Contents\s+\[/.test(updated)) {
    updated = updated.replace(/\/Contents\s*\[([^\]]*)\]/, `/Contents [$1 ${ocrStreamObjNum} 0 R]`);
  } else if (/\/Contents\s+\d+\s+\d+\s+R/.test(updated)) {
    updated = updated.replace(
      /\/Contents\s+(\d+\s+\d+\s+R)/,
      `/Contents [$1 ${ocrStreamObjNum} 0 R]`,
    );
  } else {
    updated = updated.replace(/>>\s*$/, ` /Contents ${ocrStreamObjNum} 0 R >>`);
  }

  if (/\/Resources\s*<<[\s\S]*?\/Font\s*<</.test(updated)) {
    updated = updated.replace(/\/Font\s*<</, `/Font << /F1 ${fontObjNum} 0 R `);
  } else if (/\/Resources\s*<</.test(updated)) {
    updated = updated.replace(
      /\/Resources\s*<</,
      `/Resources << /Font << /F1 ${fontObjNum} 0 R >> `,
    );
  } else {
    updated = updated.replace(/>>\s*$/, ` /Resources << /Font << /F1 ${fontObjNum} 0 R >> >> >>`);
  }
  return updated;
}

/**
 * Burns `OcrPageResult` word boxes into a PDF as invisible searchable text (`3 Tr`)
 * via an incremental update, preserving existing page content and visual fidelity.
 */
export function exportSearchablePdf(
  pdfBytes: Uint8Array,
  ocrPages: readonly OcrPageResult[],
  pageSizes: readonly { width: number; height: number }[],
  options: SearchablePdfOptions = {},
): Uint8Array {
  if (ocrPages.length === 0) return pdfBytes;
  const latin1 = decodeLatin1(pdfBytes);
  const rootMatch = latin1.match(/\/Root\s+(\d+)\s+\d+\s+R/);
  const rootObjNum = rootMatch?.[1] ? Number.parseInt(rootMatch[1], 10) : 1;
  const prevMatches = [...latin1.matchAll(/startxref\s+(\d+)/g)];
  const prevXref = Number.parseInt(prevMatches.at(-1)?.[1] ?? "0", 10);
  const objects = parseIndirectObjects(pdfBytes);
  let nextObjNum =
    Math.max(
      objects.reduce((m, o) => Math.max(m, o.objectNumber), 0),
      rootObjNum,
    ) + 1;
  const pageMetas = findPageObjectMeta(latin1);

  const chunks: Uint8Array[] = [pdfBytes];
  let cursor = pdfBytes.byteLength;
  const entries: Array<{ objNum: number; offset: number }> = [];
  if (pdfBytes.length > 0 && pdfBytes[pdfBytes.length - 1] !== 0x0a) {
    chunks.push(ASCII_ENCODER.encode("\n"));
    cursor += 1;
  }
  const pushObj = (objNum: number, body: string): void => {
    const raw = ASCII_ENCODER.encode(`${objNum} 0 obj\n${body}\nendobj\n`);
    entries.push({ objNum, offset: cursor });
    chunks.push(raw);
    cursor += raw.byteLength;
  };

  const fontObjNum = nextObjNum++;
  pushObj(fontObjNum, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  for (const ocrPage of ocrPages) {
    const meta = pageMetas[ocrPage.pageIndex];
    if (!meta) continue;
    const size = pageSizes[ocrPage.pageIndex] ?? { width: 612, height: 792 };
    const streamText = buildInvisibleOcrTextStream(ocrPage.words, size.width, size.height, options);
    if (!streamText) continue;
    const streamObjNum = nextObjNum++;
    pushObj(streamObjNum, `<< /Length ${streamText.length} >>\nstream\n${streamText}\nendstream`);
    pushObj(meta.objNum, attachOcrOverlayToPageDict(meta.dictBody, streamObjNum, fontObjNum));
  }

  if (entries.length === 1) {
    return pdfBytes;
  }

  const xrefOffset = cursor;
  const xrefLines = ["xref"];
  for (const entry of entries) {
    xrefLines.push(`${entry.objNum} 1`, `${String(entry.offset).padStart(10, "0")} 00000 n `);
  }
  xrefLines.push(
    "trailer",
    `<< /Size ${nextObjNum} /Root ${rootObjNum} 0 R /Prev ${prevXref} >>`,
    "startxref",
    String(xrefOffset),
    "%%EOF\n",
  );
  chunks.push(ASCII_ENCODER.encode(xrefLines.join("\n")));
  return concatBytes(chunks);
}
