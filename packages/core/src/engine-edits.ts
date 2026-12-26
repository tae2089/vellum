import type { RedactionResult } from "./annotation-types.js";
import { VellumError } from "./errors.js";
import type { DocumentAdapter, ImportXfdfOptions } from "./types.js";

class PendingEdits {
  count = 0;
  resolve!: () => void;
  readonly settled = new Promise<void>((resolve) => {
    this.resolve = resolve;
  });
}

/** The revision spans the engine's lifetime. Only PDF edits require serializing its bytes. */
export class EngineEdits {
  revision = 0;
  documentDirty = false;
  private pending: PendingEdits | null = null;

  getPending(): Promise<void> | null {
    return this.pending?.settled ?? null;
  }

  /** Only the waiting promise absorbs failures. The edit still rejects for its caller. */
  async track<T>(edit: (current: () => boolean) => Promise<T>): Promise<T> {
    this.pending ??= new PendingEdits();
    const batch = this.pending;
    batch.count++;
    try {
      return await edit(() => this.pending === batch);
    } finally {
      if (--batch.count === 0) {
        if (this.pending === batch) this.pending = null;
        batch.resolve();
      }
    }
  }

  /** A reused adapter may still complete work from the document it previously held. */
  resetDocument(): void {
    this.pending = null;
    this.documentDirty = false;
  }

  documentChanged(): void {
    this.revision++;
    this.documentDirty = true;
  }

  async annotation<T extends string | boolean>(request: Promise<T> | undefined): Promise<T> {
    if (!request)
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    return this.track(async (current) => {
      const result = await request;
      if (result && current()) this.revision++;
      return result;
    });
  }

  async importXfdf(
    adapter: DocumentAdapter,
    xfdf: string,
    options?: ImportXfdfOptions,
  ): Promise<number> {
    return this.track(async (current) => {
      if (!adapter.importXfdf)
        throw new VellumError("XFDF_IMPORT_FAILED", "Active adapter does not support XFDF import.");
      // A zero-count replacement can remove previous annotations. Queue the read before the import.
      const existing =
        options?.mode === "replace" &&
        adapter.listAnnotations?.().then(
          (annotations) => annotations.length > 0,
          () => false,
        );
      const count = await adapter.importXfdf(xfdf, options);
      if ((count > 0 || (await existing)) && current()) this.revision++;
      return count;
    });
  }

  async form(request: Promise<boolean> | undefined): Promise<boolean> {
    if (!request) return false;
    return this.track(async (current) => {
      const changed = await request;
      if (changed && current()) this.documentChanged();
      return changed;
    });
  }

  async layers(request: Promise<void> | undefined): Promise<void> {
    if (!request) return;
    return this.track(async (current) => {
      await request;
      if (current()) this.documentChanged();
    });
  }

  async redaction(request: Promise<RedactionResult>): Promise<RedactionResult> {
    return this.track(async (current) => {
      const result = await request;
      if (current() && (result.appliedRegions > 0 || result.pagesModified > 0))
        this.documentChanged();
      return result;
    });
  }
}
