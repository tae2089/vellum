import type { DocumentInfo, EngineOptions } from "../types.js";
import { AdapterLoad } from "./adapter-load.js";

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
