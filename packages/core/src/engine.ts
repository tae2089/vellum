import { ImageDocumentAdapter } from "./adapters/image-adapter.js";
import { PdfWasmDocumentAdapter } from "./adapters/pdf-wasm-adapter.js";
import { toVellumError, VellumError } from "./errors.js";
import type {
  DocumentAdapter,
  DocumentInfo,
  DocumentSource,
  EngineOptions,
  LoadedDocumentSource,
  PageTextContent,
  RenderOptions,
  Rotation,
  SearchOptions,
  SearchResult,
  ViewerState,
} from "./types.js";

type StateListener = (state: ViewerState) => void;

async function resolveSource(source: DocumentSource): Promise<LoadedDocumentSource> {
  if (typeof source === "string" || source instanceof URL) {
    const urlStr = source.toString();
    const res = await fetch(urlStr);
    if (!res.ok) {
      throw new VellumError(
        "FETCH_FAILED",
        `Failed to fetch document (${res.status} ${res.statusText}): ${urlStr}`,
        { details: { status: res.status, url: urlStr } },
      );
    }
    const buf = await res.arrayBuffer();
    const fileName = urlStr.split("?")[0]?.split("/").pop() || "document";
    return {
      bytes: new Uint8Array(buf),
      fileName,
      mimeType: res.headers.get("content-type") || "",
    };
  }
  if (typeof File !== "undefined" && source instanceof File) {
    const buf = await source.arrayBuffer();
    return {
      bytes: new Uint8Array(buf),
      fileName: source.name,
      mimeType: source.type || "",
    };
  }
  if (source instanceof Blob) {
    const buf = await source.arrayBuffer();
    return {
      bytes: new Uint8Array(buf),
      fileName: "document",
      mimeType: source.type || "",
    };
  }
  if (source instanceof Uint8Array) {
    return { bytes: source, fileName: "document", mimeType: "" };
  }
  return { bytes: new Uint8Array(source), fileName: "document", mimeType: "" };
}

export class VellumEngine {
  private readonly options: EngineOptions;
  private readonly adapters: DocumentAdapter[];
  private activeAdapter: DocumentAdapter | null = null;
  private listeners = new Set<StateListener>();
  private state: ViewerState;

  constructor(options: EngineOptions = {}) {
    this.options = options;
    this.adapters = [
      ...(options.adapters ?? []),
      new PdfWasmDocumentAdapter(),
      new ImageDocumentAdapter(),
    ];
    this.state = {
      loaded: false,
      loading: false,
      error: null,
      errorCode: null,
      document: null,
      currentPage: 1,
      zoom: 1,
      rotation: 0,
      crossOriginIsolated: typeof self !== "undefined" ? Boolean(self.crossOriginIsolated) : false,
    };
  }

  registerAdapter(adapter: DocumentAdapter): void {
    this.adapters.unshift(adapter);
  }

  getState(): ViewerState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<ViewerState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  async load(source: DocumentSource): Promise<DocumentInfo> {
    this.setState({ loading: true, error: null, errorCode: null });
    try {
      const resolved = await resolveSource(source);
      const adapter = this.adapters.find((a) =>
        a.canHandle(resolved.mimeType, resolved.fileName, resolved.bytes),
      );
      if (!adapter) {
        throw new VellumError(
          "UNSUPPORTED_FORMAT",
          `Unsupported document format: "${resolved.fileName}" (${resolved.mimeType || "unknown"})`,
          { details: { fileName: resolved.fileName, mimeType: resolved.mimeType || "unknown" } },
        );
      }

      if (this.activeAdapter && this.activeAdapter !== adapter) {
        this.activeAdapter.dispose();
      }
      this.activeAdapter = adapter;

      const docInfo = await adapter.load(resolved, this.options);
      this.setState({
        loaded: true,
        loading: false,
        error: null,
        errorCode: null,
        document: docInfo,
        currentPage: 1,
        rotation: 0,
      });
      return docInfo;
    } catch (err) {
      const vellumErr = toVellumError(err);
      this.setState({
        loading: false,
        loaded: false,
        error: vellumErr.message,
        errorCode: vellumErr.code,
      });
      throw vellumErr;
    }
  }

  async renderPage(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    overrides?: Partial<RenderOptions>,
  ): Promise<void> {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    await this.activeAdapter.renderPage(pageIndex, canvas, {
      scale: overrides?.scale ?? this.state.zoom,
      rotation: overrides?.rotation ?? this.state.rotation,
      devicePixelRatio: overrides?.devicePixelRatio,
    });
  }

  async getPageText(pageIndex: number): Promise<PageTextContent> {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    const pageInfo = this.state.document?.pages[pageIndex];
    if (!this.activeAdapter.getPageText) {
      return {
        pageIndex,
        pageWidth: pageInfo?.width ?? 0,
        pageHeight: pageInfo?.height ?? 0,
        fullText: "",
        spans: [],
      };
    }
    return this.activeAdapter.getPageText(pageIndex);
  }

  async search(query: string, options?: SearchOptions): Promise<SearchResult> {
    if (!this.activeAdapter) {
      throw new VellumError("DOCUMENT_NOT_LOADED", "No document loaded.");
    }
    if (!query.trim()) {
      return { query, matches: [] };
    }
    if (!this.activeAdapter.search) {
      return { query, matches: [] };
    }
    return this.activeAdapter.search(query, options);
  }

  setZoom(zoom: number): void {
    const clamped = Math.min(4, Math.max(0.25, Math.round(zoom * 100) / 100));
    if (clamped !== this.state.zoom) {
      this.setState({ zoom: clamped });
    }
  }

  rotateClockwise(): void {
    const next = ((this.state.rotation + 90) % 360) as Rotation;
    this.setState({ rotation: next });
  }

  setCurrentPage(pageNumber: number): void {
    const max = this.state.document?.pageCount ?? 1;
    const clamped = Math.min(max, Math.max(1, Math.floor(pageNumber)));
    if (clamped !== this.state.currentPage) {
      this.setState({ currentPage: clamped });
    }
  }

  dispose(): void {
    if (this.activeAdapter) {
      this.activeAdapter.dispose();
      this.activeAdapter = null;
    }
    this.listeners.clear();
  }
}
