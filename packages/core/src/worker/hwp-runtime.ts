import { buildOfficeSearchRegex, findPageTextMatches } from "../adapters/office-adapter.js";
import { registerHwpWidths } from "../adapters/office-search-widths.js";
import { type AssetIntegrityMap, verifiedAsset } from "../asset-integrity.js";
import { VellumError } from "../errors.js";
import type {
  DocumentInfo,
  OutlineItem,
  PageInfo,
  PageTextContent,
  SearchMatch,
  SearchOptions,
  SearchResult,
  TextSpan,
} from "../types.js";
import { alignSpansToFullText, checkedHwpPageCount } from "./hwp-edit-helpers.js";
import {
  applyHwpEditOperation,
  type HwpEditOperation,
  type HwpEditResult,
  type RhwpEditableDocument,
} from "./hwp-edit-ops.js";
import {
  exportHwpDocument,
  type HwpExportOptions,
  type HwpExportResult,
  type RhwpExportableDocument,
} from "./hwp-export-ops.js";
import { importRuntime, RuntimeInit } from "./runtime-assets.js";

const DEFAULT_PAGE_WIDTH = 595;
const DEFAULT_PAGE_HEIGHT = 842;
const RENDER_CACHE_LIMIT = 12;

export interface RhwpDocumentInstance {
  pageCount(): number;
  getPageInfo(pageNum: number): string;
  renderPageSvg(pageNum: number): string;
  getPageText(pageIndex: number): string;
  getPageTextLayout(pageNum: number): string;
  getOutlineNavigation?(): string;
  setRenderCacheLimit?(maxPages: number): void;
  clearRenderCaches?(): void;
  free(): void;
}

export interface RhwpDocumentConstructor {
  new (data: Uint8Array): RhwpDocumentInstance;
  openWithPassword?(data: Uint8Array, password: string): RhwpDocumentInstance;
}

export interface RhwpModule {
  // biome-ignore-start lint/style/useNamingConvention: External @rhwp/core wasm-bindgen API symbols
  default: (options?: { module_or_path?: string | URL | Uint8Array }) => Promise<unknown>;
  HwpDocument: RhwpDocumentConstructor;
  // biome-ignore-end lint/style/useNamingConvention: External @rhwp/core wasm-bindgen API symbols
}

interface RawRhwpRun {
  text?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  fontSize?: number;
  charX?: number[];
}

interface RawRhwpOutlineItem {
  title?: string;
  text?: string;
  page?: number;
  pageIndex?: number;
  children?: RawRhwpOutlineItem[];
}

function installMeasureTextWidth(): void {
  const scope = globalThis as { measureTextWidth?: (font: string, text: string) => number };
  if (typeof scope.measureTextWidth === "function") return;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  let lastFont = "";
  scope.measureTextWidth = (font: string, text: string): number => {
    if (typeof OffscreenCanvas === "undefined") return text.length * 8;
    ctx ??= new OffscreenCanvas(1, 1).getContext("2d");
    if (!ctx) return text.length * 8;
    if (font !== lastFont) {
      ctx.font = font;
      lastFont = font;
    }
    return ctx.measureText(text).width;
  };
}

export function parseRhwpPageText(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    return typeof parsed === "string" ? parsed : trimmed;
  } catch {
    return raw;
  }
}

function toPositive(value: unknown, fallback: number): number {
  return typeof value === "number" && value > 0 ? value : fallback;
}

function toNumber(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

function resolveHwpMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".hwpx")) return "application/haansofthwpx";
  if (lower.endsWith(".hml")) return "application/haansofthml";
  return "application/x-hwp";
}

function freeRejectedDocument(doc: RhwpDocumentInstance): void {
  try {
    doc.free();
  } catch {
    // Preserve the original failure if the rejected WASM handle cannot be released.
  }
}

function pageLimitAfterEdit(doc: RhwpDocumentInstance, error: unknown): VellumError | undefined {
  if (error instanceof VellumError && error.code === "HWP_PAGE_LIMIT") return error;
  // A multi-step command can fail after inserting a paragraph, before the normal count check.
  try {
    checkedHwpPageCount(doc.pageCount());
  } catch (cause) {
    if (cause instanceof VellumError && cause.code === "HWP_PAGE_LIMIT") return cause;
  }
}

function readPageInfos(doc: RhwpDocumentInstance): PageInfo[] {
  const count = checkedHwpPageCount(doc.pageCount());
  const pages: PageInfo[] = [];
  for (let i = 0; i < count; i++) {
    let width = DEFAULT_PAGE_WIDTH;
    let height = DEFAULT_PAGE_HEIGHT;
    try {
      const info = JSON.parse(doc.getPageInfo(i)) as { width?: number; height?: number };
      width = toPositive(info.width, DEFAULT_PAGE_WIDTH);
      height = toPositive(info.height, DEFAULT_PAGE_HEIGHT);
    } catch {
      // Fallback to A4 default dimensions
    }
    pages.push({ pageIndex: i, width, height, rotation: 0 });
  }
  return pages;
}

export function parseRhwpTextLayout(
  rawJson: string,
  pageWidth: number,
  pageHeight: number,
): TextSpan[] {
  let runs: RawRhwpRun[] = [];
  try {
    const parsed = JSON.parse(rawJson) as { runs?: RawRhwpRun[] };
    runs = Array.isArray(parsed.runs) ? parsed.runs : [];
  } catch {
    return [];
  }

  const safeW = toPositive(pageWidth, DEFAULT_PAGE_WIDTH);
  const safeH = toPositive(pageHeight, DEFAULT_PAGE_HEIGHT);
  const spans: TextSpan[] = [];
  let cursor = 0;

  for (const run of runs) {
    const text = run.text ?? "";
    if (!text) continue;
    const h = Math.max(1, toNumber(run.h, 12));
    const span = {
      text,
      rect: {
        left: toNumber(run.x, 0) / safeW,
        top: toNumber(run.y, 0) / safeH,
        width: Math.max(0, toNumber(run.w, 0)) / safeW,
        height: h / safeH,
      },
      fontSize: toPositive(run.fontSize, h),
      charStart: cursor,
      charEnd: cursor + text.length,
    };
    registerHwpWidths(span, run.charX);
    spans.push(span);
    cursor += text.length + 1;
  }
  return spans;
}

export { alignSpansToFullText };

function parseOutlineItems(items: RawRhwpOutlineItem[]): OutlineItem[] {
  return items.map((item) => ({
    title: item.title ?? item.text ?? "",
    pageIndex:
      typeof item.pageIndex === "number"
        ? item.pageIndex
        : typeof item.page === "number"
          ? item.page
          : null,
    children: Array.isArray(item.children) ? parseOutlineItems(item.children) : [],
  }));
}

function parseRhwpOutline(rawJson?: string): OutlineItem[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson) as { outline?: RawRhwpOutlineItem[] };
    return Array.isArray(parsed.outline) ? parseOutlineItems(parsed.outline) : [];
  } catch {
    return [];
  }
}

// Third-party @rhwp/core throws opaque Error/string messages without typed codes.
function isPasswordError(err: unknown): boolean {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (code === "INVALID_PASSWORD" || code === "PASSWORD_REQUIRED") return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("비밀번호") || msg.toLowerCase().includes("password");
}

function defaultLoadRhwpModule(base: string, digest?: string) {
  return importRuntime<RhwpModule>(base, "rhwp.js", digest);
}

export class HwpRuntime {
  private readonly initialization = new RuntimeInit();
  private rhwp: RhwpModule | null = null;
  private doc: RhwpDocumentInstance | null = null;
  private pages: PageInfo[] = [];

  constructor(private readonly moduleLoader = defaultLoadRhwpModule) {}

  async init(wasmBaseUrl: string, integrity?: AssetIntegrityMap): Promise<string> {
    const base = wasmBaseUrl.replace(/\/+$/, "");
    return this.initialization.start(base, integrity, async () => {
      installMeasureTextWidth();
      const digest = integrity?.["rhwp_bg.wasm"];
      const source =
        digest === undefined
          ? `${base}/rhwp_bg.wasm`
          : await verifiedAsset(base, "rhwp_bg.wasm", digest);
      const mod = await this.moduleLoader(base, integrity?.["rhwp.js"]);
      // biome-ignore lint/style/useNamingConvention: External @rhwp/core init option key
      await mod.default({ module_or_path: source });
      this.rhwp = mod;
      return "rhwp-wasm";
    });
  }

  open(bytes: Uint8Array, fileName: string, password?: string): DocumentInfo {
    const rhwp = this.requireModule();
    let doc: RhwpDocumentInstance;
    try {
      doc =
        password && rhwp.HwpDocument.openWithPassword
          ? rhwp.HwpDocument.openWithPassword(bytes, password)
          : new rhwp.HwpDocument(bytes);
    } catch (err) {
      if (isPasswordError(err)) {
        throw new VellumError("INVALID_PASSWORD", "HWP document requires a valid password.", {
          cause: err,
        });
      }
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `Failed to open HWP document: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
    let nextPages: PageInfo[];
    let outline: DocumentInfo["outline"];
    try {
      doc.setRenderCacheLimit?.(RENDER_CACHE_LIMIT);
      nextPages = readPageInfos(doc);
      outline = parseRhwpOutline(doc.getOutlineNavigation?.());
    } catch (err) {
      freeRejectedDocument(doc);
      throw err;
    }
    // Close the prior document only after the new HWP opens and validates cleanly (#923).
    this.close();
    this.doc = doc;
    this.pages = nextPages;

    return {
      title: fileName || "HWP Document",
      mimeType: resolveHwpMimeType(fileName),
      pageCount: this.pages.length,
      pages: this.pages,
      outline,
    };
  }

  renderPageSvg(pageIndex: number): string {
    const doc = this.requireDoc();
    if (!this.pages[pageIndex]) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid HWP page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    return doc.renderPageSvg(pageIndex);
  }

  getPageText(pageIndex: number): PageTextContent {
    const doc = this.requireDoc();
    const pageInfo = this.pages[pageIndex];
    if (!pageInfo) {
      throw new VellumError("INVALID_PAGE_INDEX", `Invalid HWP page index: ${pageIndex}`, {
        details: { pageIndex },
      });
    }
    const rawSpans = parseRhwpTextLayout(
      doc.getPageTextLayout(pageIndex),
      pageInfo.width,
      pageInfo.height,
    );
    const rawText = parseRhwpPageText(doc.getPageText(pageIndex));
    const fullText = rawText || rawSpans.map((s) => s.text).join("\n");
    const spans = rawText ? alignSpansToFullText(rawSpans, fullText) : rawSpans;
    return {
      pageIndex,
      pageWidth: pageInfo.width,
      pageHeight: pageInfo.height,
      fullText,
      spans,
    };
  }

  search(query: string, options?: SearchOptions): SearchResult {
    this.requireDoc();
    const regex = buildOfficeSearchRegex(query, options);
    if (!regex) {
      return { query, matches: [] };
    }
    const matches: SearchMatch[] = [];
    for (const page of this.pages) {
      const content = this.getPageText(page.pageIndex);
      if (content.spans.length === 0 || !content.fullText) continue;
      // Match directly against logical fullText so soft-wrapped words across lines stay searchable (#1126, #555).
      matches.push(...findPageTextMatches(page.pageIndex, content.fullText, content.spans, regex));
    }
    return { query, matches };
  }

  applyEdit(command: HwpEditOperation): HwpEditResult {
    const doc = this.requireDoc();
    try {
      const res = applyHwpEditOperation(doc as unknown as RhwpEditableDocument, command);
      this.pages = readPageInfos(doc);
      return { ...res, pageCount: this.pages.length, pages: [...this.pages] };
    } catch (error) {
      const limit = pageLimitAfterEdit(doc, error);
      if (!limit) throw error;
      // RHWP already edited this handle in place. Never reuse it with stale page metadata.
      this.doc = null;
      this.pages = [];
      freeRejectedDocument(doc);
      throw limit;
    }
  }

  exportDocument(options: HwpExportOptions): HwpExportResult {
    const doc = this.requireDoc();
    return exportHwpDocument(doc as unknown as RhwpExportableDocument, options);
  }

  close(): void {
    if (this.doc) {
      this.doc.clearRenderCaches?.();
      this.doc.free();
      this.doc = null;
    }
    this.pages = [];
  }

  private requireModule(): RhwpModule {
    if (!this.rhwp) {
      throw new VellumError("WASM_LOAD_FAILED", "HWP WASM runtime is not initialized.");
    }
    return this.rhwp;
  }

  private requireDoc(): RhwpDocumentInstance {
    if (!this.doc) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "HWP document is not loaded.");
    }
    return this.doc;
  }
}
