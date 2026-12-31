import type {
  RedactionRemainingLocation,
  RedactionRemovedSecurityInfo,
  RedactionResult,
} from "./annotation-types.js";
import { runDocumentEdit } from "./document-edit.js";
import { VellumError } from "./errors.js";
import type { DocumentAdapter, ImportXfdfOptions } from "./types.js";

/** Returns true when a worker error indicates unrecoverable rollback failure (#1335). */
export function isUnrecoverableRollbackError(err: unknown): err is VellumError {
  return (
    err instanceof VellumError &&
    err.code === "PAGE_OPERATION_FAILED" &&
    /could not be restored/i.test(err.message)
  );
}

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
  openedAt = 0;
  active?: number;
  private annotations = { revision: 0, saved: 0, pending: 0 };
  remainingRedactionLocations: readonly RedactionRemainingLocation[] = [];
  removedRedactionSecurity: RedactionRemovedSecurityInfo | null = null;
  interruption: "PDF_WORKER_ABORTED_UNSAVED" | "PDF_WORKER_ABORTED" | null = null;

  pdfAborted() {
    const { revision, saved, pending } = this.annotations;
    this.interruption =
      pending || saved !== revision ? "PDF_WORKER_ABORTED_UNSAVED" : "PDF_WORKER_ABORTED";
    return this.interruption;
  }

  save(request: () => Promise<Uint8Array>, includeAnnotations?: boolean) {
    // A failed replacement keeps the active document. Saving is not a pending edit.
    const generation = this.active;
    const document = this.annotations;
    const { revision, pending } = document;
    return runDocumentEdit(
      () => this.active === generation,
      async (current) => {
        const result = await request();
        if (current() && includeAnnotations && !pending && revision === document.revision)
          document.saved = revision;
        return result;
      },
    );
  }

  private async trackAnnotations<T>(edit: () => Promise<T>, changed: (result: T) => boolean) {
    const document = this.annotations;
    document.pending++;
    return this.track(async (current) => {
      try {
        const result = await edit();
        if (current() && changed(result)) {
          document.revision++;
          this.revision++;
        }
        return result;
      } finally {
        document.pending--;
      }
    });
  }

  documentDirty = false;
  private pending: PendingEdits | null = null;

  getPending(): Promise<void> | null {
    return this.pending?.settled ?? null;
  }

  private readonly onUnrecoverableError?: (err: VellumError) => void;
  constructor(onUnrecoverableError?: (err: VellumError) => void) {
    this.onUnrecoverableError = onUnrecoverableError;
  }

  /** Only the waiting promise absorbs failures. The edit still rejects for its caller. */
  async track<T>(edit: (current: () => boolean) => Promise<T>): Promise<T> {
    this.pending ??= new PendingEdits();
    const batch = this.pending;
    batch.count++;
    try {
      return await runDocumentEdit(() => this.pending === batch, edit);
    } catch (err) {
      if (isUnrecoverableRollbackError(err)) this.onUnrecoverableError?.(err);
      throw err;
    } finally {
      if (--batch.count === 0) {
        if (this.pending === batch) this.pending = null;
        batch.resolve();
      }
    }
  }

  /** A reused adapter may still complete work from the document it previously held. */
  resetDocument(request?: number): void {
    this.active = request;
    this.openedAt = this.revision;
    this.pending = null;
    this.documentDirty = false;
    this.annotations = { revision: 0, saved: 0, pending: 0 };
    this.remainingRedactionLocations = [];
    this.removedRedactionSecurity = null;
    this.interruption = null;
  }

  documentChanged(): void {
    this.revision++;
    this.documentDirty = true;
  }

  markSaved(generation: number | undefined, revision: number): void {
    if (this.active === generation && this.revision === revision) {
      this.documentDirty = false;
    }
  }

  async annotation<T extends string | boolean>(request: Promise<T> | undefined): Promise<T> {
    if (!request)
      throw new VellumError("ANNOTATION_FAILED", "Active adapter does not support annotations.");
    return this.trackAnnotations(() => request, Boolean);
  }

  async importXfdf(
    adapter: DocumentAdapter,
    xfdf: string,
    options?: ImportXfdfOptions,
  ): Promise<number> {
    let replaced = false;
    return this.trackAnnotations(
      async () => {
        if (!adapter.importXfdf)
          throw new VellumError(
            "XFDF_IMPORT_FAILED",
            "Active adapter does not support XFDF import.",
          );
        // A zero-count replacement can remove previous annotations. Queue the read before the import.
        const existing =
          options?.mode === "replace" &&
          adapter.listAnnotations?.().then(
            (annotations) => annotations.length > 0,
            () => false,
          );
        const count = await adapter.importXfdf(xfdf, options);
        if (!count && existing) replaced = await existing;
        return count;
      },
      (count) => count > 0 || replaced,
    );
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

  getRemainingRedactionLocations = () => this.remainingRedactionLocations;
  getRemovedRedactionSecurity = () => this.removedRedactionSecurity;
  async restoreRemovedSecurity(
    adapter: DocumentAdapter | null,
    info: RedactionRemovedSecurityInfo | null,
    hadSigs?: boolean,
  ): Promise<void> {
    this.removedRedactionSecurity = info;
    await (
      adapter as {
        setRedactionSecurityState?: (
          s: RedactionRemovedSecurityInfo | null,
          h?: boolean,
        ) => Promise<void>;
      } | null
    )?.setRedactionSecurityState?.(info, hadSigs);
  }

  async redaction(request: Promise<RedactionResult>): Promise<RedactionResult> {
    return this.track(async (current) => {
      const result = await request;
      if (current() && (result.appliedRegions > 0 || result.pagesModified > 0)) {
        this.remainingRedactionLocations = result.remainingLocations ?? [];
        if (result.securityRemoved && result.originalEncryption) {
          this.removedRedactionSecurity = result.originalEncryption;
        }
        this.documentChanged();
      }
      return result;
    });
  }
}
