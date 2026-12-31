import type {
  Annotation,
  AnnotationHistoryState,
  ApplyRedactionsOptions,
  RedactionRegion,
  RedactionResult,
} from "./annotation-types.js";
import type { PdfComplianceReport } from "./compliance.js";
import type { VellumErrorCode } from "./errors.js";
import type { FormField } from "./form-field-types.js";
import type { VellumLocale } from "./i18n.js";
import type { PdfAConvertOptions } from "./pdfa-converter.js";
import type { RenderOptions } from "./render-options.js";
import type { SaveDocumentOptions } from "./save-types.js";
import type { PdfSignatureReport, SignatureVerifyOptions } from "./signature-types.js";
import type { WorkerPdfAConvertResult } from "./worker/worker-client-ops.js";

export type { RenderOptions } from "./render-options.js";
export type {
  AnnotationImageFallbackEntry,
  AnnotationImageFallbackReason,
  AnnotationImageFallbackWarning,
  SaveDocumentBufferResult,
  SaveDocumentOptions,
  SaveDocumentResult,
} from "./save-types.js";
export type * from "./signature-types.js";

export type Rotation = 0 | 90 | 180 | 270;

export interface PageMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PageInfo {
  pageIndex: number;
  width: number;
  height: number;
  rotation: Rotation;
  /** Unrotated page margins in page units (pt for DOCX, px for HWP) when available. */
  margins?: PageMargins;
  /** Unrotated PDF `/CropBox` `[x0, y0, x1, y1]` in user-space points when available (#1029). */
  cropBox?: readonly [number, number, number, number];
  /** The page's `/UserUnit`, when it is not 1. `width` and `height` of a loaded document include it. */
  userUnit?: number;
  /** Sound and video stored in the page, read only when `load` is called (#3381). */
  media?: import("./render-options.js").PageMedia[];
  /** The frozen rows and columns of a worksheet page: how tall and wide they are, in page px. */
  xlsxFrozenPane?: { rowHeight: number; columnWidth: number; rightToLeft?: boolean };
}

export interface PrintPageInfo extends PageInfo {
  /** Index of the corresponding screen page; `pageIndex` indexes the print layout. */
  sourcePageIndex: number;
  /** Physical paper size, when the layout sets a fixed stock size. */
  paperSize?: "letter" | "legal" | "a3" | "a4" | "a5" | "jis-b5";
}

export interface OutlineItem {
  title: string;
  pageIndex: number | null;
  /** Absolute HTTP(S) target for a PDF bookmark without a page destination. */
  uri?: string;
  children: OutlineItem[];
}

export type PdfPermissionAccessLevel = "owner" | "user" | "unknown";
export interface DocumentInfo {
  title: string;
  mimeType: string;
  pageCount: number;
  pages: PageInfo[];
  /** Paper layout, when distinct from the screen layout described by `pages`. */
  printPages?: readonly PrintPageInfo[];
  outline: OutlineItem[];
  warnings?: string[];
  /** Extracted PDF encryption permission flags when the document is encrypted (#988). */
  permissions?: PdfEncryptionPermissions;
  /** True only when verified as unlocked with the owner password (#988, #1331). */
  openedWithOwnerPassword?: boolean;
  permissionAccessLevel?: PdfPermissionAccessLevel;
  /** Declarative PDF encryption metadata when the document is encrypted (#4040). */
  encryption?: import("./annotation-types.js").RedactionRemovedSecurityInfo;
  /** Whether the active session can re-encrypt with the same password and `/P` flags (#4040). */
  canPreserveEncryption?: boolean;
  /** Updated layer list after importing pages with optional content. */
  mergedLayers?: import("./pdf-layers.js").PdfLayerMetadata;
  /** Which parser path produced this document (`"ts"` or `"wasm"`) for diagnostics (#1181). */
  parserPath?: "ts" | "wasm";
}

export type DocumentSource = string | URL | File | Blob | ArrayBuffer | Uint8Array;

export interface LoadedDocumentSource {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  /** True when the loader freshly allocated `bytes` so ownership can be transferred zero-copy. */
  transferable?: boolean;
  /** Total logical file size when `bytes` holds only a 64 KiB magic header prefix (#3971). */
  totalSize?: number;
  /** Optional random-access slice reader for streaming/on-demand adapters (#3971). */
  randomAccess?: import("./random-access-source.js").RandomAccessSource;
}

export interface NormalizedRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TextSpan {
  text: string;
  rect: NormalizedRect;
  fontSize: number;
  charStart: number;
  charEnd: number;
  cell?: { sheetIndex: number; row: number; column: number }; // Worksheet coordinates, across pages.
  tableCell?: { tableIndex: number; row: number; column: number };
}

export interface PageTextContent {
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  fullText: string;
  spans: TextSpan[];
  /** Optional visible glyph spans for native selection when searchable text uses coarser spans. */
  selectionSpans?: TextSpan[];
}

export interface SearchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface SearchMatch {
  pageIndex: number;
  rects: NormalizedRect[];
}

export interface SearchResult {
  query: string;
  matches: SearchMatch[];
}

export type { FormField, FormFieldType } from "./form-field-types.js";

export interface PageLink {
  id: string;
  pageIndex: number;
  rect: NormalizedRect;
  uri: string | null;
  destPageIndex: number | null;
  destRect?: NormalizedRect; // Within the destination page before rotation.
  tooltip?: string; // Screen tip written by the document's author.
}

export interface PdfEncryptionPermissions {
  print?: boolean;
  copy?: boolean;
  modify?: boolean;
  annotate?: boolean;
}

export type PdfEncryptionAlgorithm = "rc4-128" | "aes-128" | "aes-256";

export interface PdfEncryptionOptions {
  userPassword: string;
  ownerPassword?: string;
  permissions?: PdfEncryptionPermissions;
  /** Encryption algorithm: `"aes-256"` (default, V=5/R=6), `"aes-128"` (V=4/R=4), or legacy `"rc4-128"` (V=2/R=3, emits warning). */
  algorithm?: PdfEncryptionAlgorithm;
  /** Optional deterministic 16-byte PDF `/ID` (defaults to random 16-byte value). */
  documentId?: Uint8Array;
  /** Optional raw signed 32-bit PDF `/P` permission bitmask to preserve non-dialog flags (#3977). */
  rawPermissionFlags?: number;
}

export interface PdfOptimizeOptions {
  /** Target DPI threshold for image downsampling metadata (e.g. `150` or `96`). */
  downsampleDpi?: number;
  /** Remove indirect objects unreachable from trailer `/Root` and `/Info` (default `true`). */
  removeUnusedObjects?: boolean;
  /** Deduplicate identical indirect stream objects via SHA-256 hashing (default `true`). */
  deduplicateStreams?: boolean;
  /** Prepend a Fast Web View `/Linearized 1` hint dictionary header. */
  linearize?: boolean;
  /** Optional cumulative decompression cap (bytes) across all images during optimization (#958). */
  maxTotalInflateBytes?: number;
  /** Optional per-image decompression cap (bytes) during optimization (#958). */
  maxImageInflateBytes?: number;
}

export interface PdfOptimizeResult {
  bytes: Uint8Array;
  originalSize: number;
  optimizedSize: number;
  removedObjectCount: number;
  deduplicatedStreamCount?: number;
  downsampledImageCount?: number;
  skippedOversizedImageCount?: number;
  warnings?: string[];
  linearized: boolean;
}

export interface ImportXfdfOptions {
  mode?: "merge" | "replace";
}

export interface DocumentAdapter {
  readonly id: string;
  /** True when `load()` can accept a 64 KiB header prefix + `randomAccess` slice source (#3971). */
  readonly supportsRandomAccess?: boolean;
  canHandle(mimeType: string, fileName: string, bytes: Uint8Array): boolean;
  load(source: LoadedDocumentSource, options: EngineOptions): Promise<DocumentInfo>;
  renderPage(pageIndex: number, canvas: HTMLCanvasElement, options: RenderOptions): Promise<void>;
  renderPageTiles?(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    viewport: { scrollLeft: number; scrollTop: number; width: number; height: number },
    options: RenderOptions,
  ): Promise<number>;
  getPageText?(pageIndex: number, options?: { signal?: AbortSignal }): Promise<PageTextContent>;
  search?(query: string, options?: SearchOptions): Promise<SearchResult>;
  clearSearchIndex?(): Promise<void>;
  addAnnotation?(annotation: Annotation): Promise<string>;
  removeAnnotation?(id: string): Promise<boolean>;
  updateAnnotation?(annotation: Annotation): Promise<boolean>;
  clearAnnotations?(): Promise<boolean>;
  listAnnotations?(order?: "workspace"): Promise<Annotation[]>;
  undo?(): Promise<boolean>;
  redo?(): Promise<boolean>;
  getHistoryState?(): Promise<AnnotationHistoryState>;
  exportXfdf?(): Promise<string>;
  importXfdf?(xfdf: string, options?: ImportXfdfOptions): Promise<number>;
  exportAnnotationsJson?(): Promise<string>;
  deletePage?(pageIndex: number): Promise<DocumentInfo>;
  rotatePage?(pageIndex: number, deltaDegrees: 90 | 180 | 270): Promise<DocumentInfo>;
  movePage?(fromIndex: number, toIndex: number): Promise<DocumentInfo>;
  mergeDocument?(bytes: Uint8Array, fileName?: string): Promise<DocumentInfo>;
  saveDocument?(options?: SaveDocumentOptions): Promise<Uint8Array>;
  applyRedactions?(
    regions: RedactionRegion[],
    options?: ApplyRedactionsOptions,
  ): Promise<RedactionResult>;
  getFormFields?(pageIndex: number, options?: { signal?: AbortSignal }): Promise<FormField[]>;
  setFormFieldValue?(p: number, a: number, v: string | boolean): Promise<boolean>;
  getPageLinks?(pageIndex: number, options?: { signal?: AbortSignal }): Promise<PageLink[]>;
  extractPages?(
    pageIndices: number[],
    onWarning?: (warning: string) => void,
    options?: Pick<SaveDocumentOptions, "encryption" | "removeSecurity">,
  ): Promise<Uint8Array>;
  setLayerVisibility?(hiddenObjNums: number[]): Promise<void>;
  verifySignatures?(options?: SignatureVerifyOptions): Promise<PdfSignatureReport>;
  validateCompliance?(): Promise<PdfComplianceReport>;
  optimizeDocument?(options?: PdfOptimizeOptions): Promise<PdfOptimizeResult>;
  convertToPdfA2b?(options?: PdfAConvertOptions): Promise<WorkerPdfAConvertResult>;
  dispose(): void;
}

export interface EngineOptions {
  /** Self-hosted static path containing wasm/, fonts/, and cmaps/. */
  assetsPath?: string;
  /** Base URL/path containing fonts.json and webfont files for on-demand substitution. */
  customFontUrl?: string;
  /** Optional host allowlist of fonts.json entry IDs and expected SHA-256 hex digests. */
  fontIntegrity?: Readonly<Record<string, string>>;
  /** Disable generic browser/system font fallback when custom fonts are configured. */
  disableBrowserFontSubstitution?: boolean;
  /** Optional password for encrypted PDFs. */
  password?: string;
  /** Custom DocumentAdapter instances (e.g., future Office/HWP adapters). */
  adapters?: DocumentAdapter[];
  /** Locale for default error and UI messages. */
  locale?: VellumLocale;
  /** Default trusted root CA SHA-256 fingerprints for signature verification (#550). */
  trustedRootFingerprints?: readonly string[];
  /** Optional expected SHA-256 hashes keyed by runtime worker asset filename (#901). */
  assetIntegrity?: Record<string, string>;
  /** Host URL approval for Workers and dynamically loaded script modules. */
  trustedTypesPolicy?: import("./trusted-scripts.js").TrustedTypesPolicyLike;
  /** Optional allowlist of adapter IDs permitted on this engine instance (#909). */
  allowedAdapters?: readonly string[];
  /** Omit address headers from rendered email, page text and search results. */
  hideAddressHeaders?: boolean;
  /** Respect PDF permission flags (print/copy/modify/annotate) in viewer UI (default: `false`, advisory only, #988). */
  respectPermissions?: boolean;
  /** Explicitly allowed cross-origin HTTPS asset origins for `assetsPath` (same-origin only by default, #971). */
  allowedAssetOrigins?: readonly string[];
  /** Optional allowlist of external link domains permitted in `<vellum-viewer>` (#973). */
  allowedLinkDomains?: readonly string[];
  /** Opt-in: require `crossOriginIsolated` (COOP/COEP). Default `false` uses Transferable mode (#1036). */
  requireCrossOriginIsolated?: boolean;
  /** Default maximum permitted document size in bytes (defaults to `100 MiB`). */
  maxDocumentBytes?: number;
  /** Maximum permitted size for streaming/random-access documents (defaults to `~4 GiB` when unset). */
  maxStreamingDocumentBytes?: number;
  /** Disable interactive AcroForm fields (#1038). */
  disableForms?: boolean;
  /** Disable text-layer selection (#1038). */
  disableTextSelection?: boolean;
  /** Keep active drawing/redaction tool selected after placing a shape (#1038). */
  keepSelectedTool?: boolean;
  /** Custom redaction rectangle fill color CSS string (#1038). */
  redactionFillColor?: string;
  /** Custom redaction rectangle outline color CSS string (#1038). */
  redactionOutlineColor?: string;
  /** Block browser context menu inside the viewer surface (#1038). */
  disableContextMenu?: boolean;
  /** Preserve PDF `/Info` and XMP `/Metadata` during redaction (default `false`: clears both). */
  preserveRedactionMetadata?: boolean;
  /** Throw when non-body items may still contain redacted info (#3966). */
  blockOnRemainingRedactionLocations?: boolean;
  /** Optional timeout (ms) for shared Office Worker startup, warmup, and tasks (default: `15000`). */
  officeWorkerTimeoutMs?: number;
  /** Optional timeout (ms) for HWP Worker initialization (default: `45000`). */
  hwpInitTimeoutMs?: number;
  /** Optional timeout (ms) for HWP Worker document requests (default: `30000`). */
  hwpRequestTimeoutMs?: number;
  /** Optional timeout (ms) for fetching custom PDF font manifests and assets (default: `10000`). */
  fontFetchTimeoutMs?: number;
}

export interface LoadProgress {
  loaded: number;
  total: number | null;
  ratio: number | null;
}

export interface LoadDocumentOptions {
  /** Additional HTTP headers for URL document requests (e.g., Authorization). */
  headers?: Record<string, string>;
  /** Fetch credentials mode for URL document requests. */
  credentials?: RequestCredentials;
  /**
   * Cancels URL downloads or local File/Blob reads; discards late results.
   * Rejects local cancellation with DOCUMENT_OPEN_FAILED unless abort reason is a VellumError.
   */
  signal?: AbortSignal;
  /** Optional password for encrypted PDFs. */
  password?: string;
  /** Enable HEAD + HTTP 206 Range chunk downloads when supported (default: true). */
  enableRangeStreaming?: boolean;
  /** Enable ProgressivePdfLoader streaming path for URL PDFs (default: false). */
  enableProgressiveStreaming?: boolean;
  /** Maximum concurrent HTTP 206 Range chunk requests (default: 4, clamped 1..8). */
  rangeConcurrency?: number;
  /** Chunk size in bytes for HTTP Range requests (default: 512 KiB). */
  rangeChunkSize?: number;
  /** Maximum permitted downloaded document size in bytes (default: 100 MiB). */
  maxDocumentBytes?: number;
  /** Maximum permitted size for streaming/random-access documents (defaults to `~4 GiB` when unset). */
  maxStreamingDocumentBytes?: number;
  /** Incremental download progress callback. */
  onProgress?: (progress: LoadProgress) => void;
}

export interface ViewerState {
  loaded: boolean;
  loading: boolean;
  loadProgress: LoadProgress | null;
  error: string | null;
  errorCode: VellumErrorCode | null;
  document: DocumentInfo | null;
  currentPage: number;
  zoom: number;
  rotation: Rotation;
  crossOriginIsolated: boolean;
}
