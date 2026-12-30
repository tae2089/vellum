import type { DocumentInfo, EngineOptions } from "../types.js";
import { AdapterLoad } from "./adapter-load.js";

interface RuntimeClient {
  init(
    base: string,
    policy?: EngineOptions["trustedTypesPolicy"],
    integrity?: EngineOptions["assetIntegrity"],
    customFontUrl?: string,
    fontIntegrity?: EngineOptions["fontIntegrity"],
    fontFetchTimeoutMs?: number,
  ): Promise<string>;
}

/** Pass only cloneable digests to the init message. Keep host policy functions local. */
export function initDocumentWorker(worker: RuntimeClient, base: string, options: EngineOptions) {
  if (options.assetIntegrity)
    return worker.init(base, options.trustedTypesPolicy, { ...options.assetIntegrity });
  if (options.trustedTypesPolicy) return worker.init(base, options.trustedTypesPolicy);
  return worker.init(base);
}

/** A relative font directory belongs to the app URL, not the Worker chunk. */
export function initPdfWorker(worker: RuntimeClient, base: string, options: EngineOptions) {
  const url = options.customFontUrl?.trim();
  const { fontIntegrity, fontFetchTimeoutMs } = options;
  if (!url && !fontIntegrity && fontFetchTimeoutMs === undefined)
    return initDocumentWorker(worker, base, options);
  let directory: string | undefined;
  try {
    if (url) {
      directory = new URL(
        url,
        typeof location === "undefined" ? "http://localhost/" : location.href,
      ).href;
    }
  } catch {
    if (!fontIntegrity) return initDocumentWorker(worker, base, options);
    // Distinguish a failed manifest URL from a host that did not request custom fonts.
    directory = "";
  }
  const integrity = options.assetIntegrity && { ...options.assetIntegrity };
  if (fontFetchTimeoutMs !== undefined) {
    return worker.init(
      base,
      options.trustedTypesPolicy,
      integrity,
      directory,
      fontIntegrity ? { ...fontIntegrity } : undefined,
      fontFetchTimeoutMs,
    );
  }
  if (fontIntegrity) {
    return worker.init(base, options.trustedTypesPolicy, integrity, directory, {
      ...fontIntegrity,
    });
  }
  return worker.init(base, options.trustedTypesPolicy, integrity, directory);
}

/** Keep an active worker intact until a replacement is ready, including on failed opens. */
export class WorkerDocumentLoad<T extends { dispose(): void }> {
  private readonly requests = new AdapterLoad();
  private committed = false;
  private version = 0;
  get generation() {
    return this.version;
  }
  private pending: { worker: T } | null = null;

  constructor(private readonly create?: () => T) {}

  async open(
    options: EngineOptions,
    active: T,
    read: (worker: T, check: () => void) => Promise<DocumentInfo>,
    publish: (worker: T, info: DocumentInfo) => void,
  ): Promise<DocumentInfo> {
    const check = this.requests.begin(options);
    const worker = this.create && (this.pending || this.committed) ? this.create() : active;
    if (this.pending && this.pending.worker !== worker) this.pending.worker.dispose();
    const job = { worker };
    this.pending = job;
    const discard = () => {
      if (this.pending !== job) return;
      this.pending = null;
      if (this.create) worker.dispose();
    };
    try {
      const info = await read(worker, check);
      check.commit(() => {
        if (this.committed && active !== worker) active.dispose();
        this.version++;
        publish(worker, info);
        this.committed = true;
        this.pending = null;
      }, discard);
      return info;
    } catch (error) {
      discard();
      check();
      throw error;
    }
  }

  dispose(active: T): void {
    this.requests.invalidate();
    this.version++;
    if (this.pending && this.pending.worker !== active) this.pending.worker.dispose();
    this.pending = null;
    this.committed = false;
    active.dispose();
  }
}
