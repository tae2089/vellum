import {
  type AnnotationCollabBridgeOptions,
  type AnnotationPermissionConfig,
  type AnnotationSyncEvent,
  type AnnotationSyncEventType,
  type AnnotationSyncPendingStatus,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
  canCreateAnnotation,
  canEditAnnotation,
} from "./collaboration-types.js";
import {
  type AnnotationRemoteError,
  type AnnotationRemoteErrorReason,
  advanceVersionStamp,
  compareVersion,
  filterOutIds,
  MAX_COLLAB_FUTURE_SKEW_MS,
  MAX_COLLAB_HISTORY_SIZE,
  MAX_COLLAB_MESSAGE_BYTES,
  scopeXfdfForMutation,
  type VersionStamp,
  validateRemoteEvent,
} from "./collaboration-validation.js";

export {
  type AnnotationCollabBridgeOptions,
  type AnnotationPermissionConfig,
  type AnnotationRemoteError,
  type AnnotationRemoteErrorReason,
  type AnnotationSyncEvent,
  type AnnotationSyncEventType,
  type AnnotationSyncPendingStatus,
  type AnnotationSyncTarget,
  type AnnotationSyncTransport,
  canCreateAnnotation,
  canEditAnnotation,
  MAX_COLLAB_FUTURE_SKEW_MS,
  MAX_COLLAB_HISTORY_SIZE,
  MAX_COLLAB_MESSAGE_BYTES,
};

interface QueuedRemoteTask {
  event: AnnotationSyncEvent;
  incoming: VersionStamp;
  resolve: (count: number) => void;
  reject: (err: unknown) => void;
}

interface ApplyOutcome {
  applied: boolean;
  count: number;
}

let nextAutoPeerSeq = 1;

function resolvePositiveLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function resolveNonNegativeLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export class AnnotationCollabBridge {
  private readonly target: AnnotationSyncTarget;
  private readonly transport: AnnotationSyncTransport;
  private readonly author: string | null;
  private readonly peerId: string;
  private readonly onRemoteApplied?: () => void;
  private readonly onRemoteError?: (error: AnnotationRemoteError) => void;
  private readonly maxFutureSkewMs: number;
  private readonly maxMessageBytes: number;
  private readonly maxHistorySize: number;
  private readonly now: () => number;
  private readonly unsubscribe: () => void;
  private activeRemoteCount = 0;
  private activeRemoteInFlight = false;
  private disposed = false;
  private readonly tombstones = new Map<string, VersionStamp>();
  private readonly versions = new Map<string, VersionStamp>();
  private readonly births = new Map<string, VersionStamp>();
  private readonly remoteQueue: QueuedRemoteTask[] = [];
  private readonly pendingQueue: Array<{ type: AnnotationSyncEventType; annotationId?: string }> =
    [];
  private readonly preparingOps = new Set<object>();
  private handedOffCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;

  constructor(
    target: AnnotationSyncTarget,
    transport: AnnotationSyncTransport,
    options?: AnnotationCollabBridgeOptions,
  ) {
    this.target = target;
    this.transport = transport;
    this.author = options?.author ?? null;
    this.peerId = options?.peerId ?? `peer-${nextAutoPeerSeq++}`;
    this.onRemoteApplied = options?.onRemoteApplied;
    this.onRemoteError = options?.onRemoteError;
    this.maxFutureSkewMs = resolveNonNegativeLimit(
      options?.maxFutureSkewMs,
      MAX_COLLAB_FUTURE_SKEW_MS,
    );
    this.maxMessageBytes = resolvePositiveLimit(options?.maxMessageBytes, MAX_COLLAB_MESSAGE_BYTES);
    this.maxHistorySize = resolvePositiveLimit(options?.maxHistorySize, MAX_COLLAB_HISTORY_SIZE);
    this.now = options?.now ?? (() => Date.now());
    this.unsubscribe = this.transport.onReceive((event) => {
      void this.applyRemote(event).catch(() => {});
    });
  }

  private notifyRemoteError(error: AnnotationRemoteError): void {
    if (this.disposed) return;
    this.onRemoteError?.(error);
  }

  private recordLocalVersion(
    type: AnnotationSyncEventType,
    annotationId: string | undefined,
    timestamp: string,
    tsMs: number,
  ): void {
    if (!annotationId) return;
    const stamp: VersionStamp = {
      timestamp,
      tsMs,
      author: this.author ?? "",
      peerId: this.peerId,
      deleted: type === "delete",
    };
    advanceVersionStamp(this.versions, annotationId, stamp, this.maxHistorySize);
    if (type === "delete") {
      advanceVersionStamp(this.tombstones, annotationId, stamp, this.maxHistorySize);
    } else if (type === "add" || type === "import") {
      advanceVersionStamp(this.births, annotationId, stamp, this.maxHistorySize);
      const tomb = this.tombstones.get(annotationId);
      if (tomb && compareVersion(stamp, tomb) > 0) this.tombstones.delete(annotationId);
    }
  }

  /**
   * Returns per-connection pending/preparing and transport-handoff counters
   * without exposing annotation content, IDs, or user metadata (#1257).
   */
  getPendingStatus(): AnnotationSyncPendingStatus {
    const queuedCount = this.pendingQueue.length;
    const preparingCount = this.preparingOps.size;
    const unsentCount = queuedCount + preparingCount;
    return {
      queuedCount,
      preparingCount,
      unsentCount,
      hasUnsentChanges: unsentCount > 0,
      handedOffCount: this.handedOffCount,
      failedCount: this.failedCount,
      cancelledCount: this.cancelledCount,
      disposed: this.disposed,
    };
  }

  private sendToTransport(event: AnnotationSyncEvent): void {
    try {
      this.transport.send(event);
      this.handedOffCount += 1;
    } catch (err) {
      this.failedCount += 1;
      throw err;
    }
  }

  async broadcast(type: AnnotationSyncEventType, annotationId?: string): Promise<void> {
    if (this.disposed) return;
    const tsMs = this.now();
    const timestamp = new Date(tsMs).toISOString();
    this.recordLocalVersion(type, annotationId, timestamp, tsMs);
    if (this.activeRemoteCount > 0) {
      this.pendingQueue.push({ type, annotationId });
      return;
    }
    const opToken = {};
    this.preparingOps.add(opToken);
    let xfdf: string;
    try {
      xfdf = await this.target.exportXfdf();
    } catch (err) {
      if (this.preparingOps.delete(opToken) && !this.disposed) {
        this.failedCount += 1;
      }
      throw err;
    }
    if (!this.preparingOps.delete(opToken) || this.disposed) return;
    this.sendToTransport({
      type,
      annotationId,
      xfdf,
      author: this.author,
      peerId: this.peerId,
      timestamp,
    });
  }

  private shouldRejectRemoteDelete(id: string, incoming: VersionStamp): boolean {
    const tomb = this.tombstones.get(id);
    if (tomb && compareVersion(incoming, tomb) <= 0) return true;
    const birth = this.births.get(id);
    return Boolean(birth && compareVersion(incoming, birth) < 0);
  }

  private async applyRemoteDelete(id: string, incoming: VersionStamp): Promise<ApplyOutcome> {
    if (this.shouldRejectRemoteDelete(id, incoming)) return { applied: false, count: 0 };
    let count = 0;
    if (this.target.removeAnnotation) {
      count = (await this.target.removeAnnotation(id)) ? 1 : 0;
    } else {
      const localXfdf = await this.target.exportXfdf();
      const filtered = filterOutIds(localXfdf, new Set([id]));
      if (filtered === null) {
        throw new Error("Unable to parse local XFDF for remote delete.");
      }
      count = await this.target.importXfdf(filtered, { mode: "replace" });
    }
    if (this.disposed) return { applied: false, count: 0 };
    // Record tombstone and version ONLY after delete succeeds without regressing versions (#1320, #1607).
    advanceVersionStamp(this.tombstones, id, incoming, this.maxHistorySize);
    advanceVersionStamp(this.versions, id, incoming, this.maxHistorySize);
    return { applied: true, count };
  }

  private shouldRejectSingleEvent(event: AnnotationSyncEvent, incoming: VersionStamp): boolean {
    const id = event.annotationId;
    if (!id) return false;
    const tomb = this.tombstones.get(id);
    if (tomb) {
      if (event.type === "update") return true;
      if (compareVersion(incoming, tomb) <= 0) return true;
    }
    const localVer = this.versions.get(id);
    return Boolean(localVer && compareVersion(incoming, localVer) < 0);
  }

  private recordAppliedMutation(
    event: AnnotationSyncEvent,
    incoming: VersionStamp,
    keptIds: readonly string[],
  ): void {
    const ids = new Set<string>(keptIds);
    if (event.annotationId) ids.add(event.annotationId);
    for (const id of ids) {
      advanceVersionStamp(this.versions, id, incoming, this.maxHistorySize);
      if (event.type === "add" || event.type === "import") {
        advanceVersionStamp(this.births, id, incoming, this.maxHistorySize);
        const tomb = this.tombstones.get(id);
        if (tomb && compareVersion(incoming, tomb) > 0) this.tombstones.delete(id);
      }
    }
  }

  private async applyRemoteMutation(
    event: AnnotationSyncEvent,
    incoming: VersionStamp,
  ): Promise<ApplyOutcome> {
    if (this.shouldRejectSingleEvent(event, incoming)) return { applied: false, count: 0 };
    const scoped = scopeXfdfForMutation(
      event.xfdf,
      event.annotationId,
      this.tombstones,
      this.versions,
      incoming,
      event.type,
    );
    if (scoped.emptyAfterFilter) return { applied: false, count: 0 };
    const count = await this.target.importXfdf(scoped.xfdf, { mode: "merge" });
    if (this.disposed) return { applied: false, count: 0 };
    // Record versions & clear superseded tombstones ONLY after import succeeds (#1337, #1607).
    this.recordAppliedMutation(event, incoming, scoped.keptIds);
    return { applied: true, count };
  }

  private async flushPendingQueue(): Promise<void> {
    while (!this.disposed && this.activeRemoteCount === 0 && this.pendingQueue.length > 0) {
      const pending = this.pendingQueue.shift();
      if (!pending) break;
      try {
        await this.broadcast(pending.type, pending.annotationId);
      } catch {
        // Failure is already counted in `failedCount`; keep draining remaining ops.
      }
    }
  }

  private drainDisposedRemoteQueue(): void {
    const pending = this.remoteQueue.splice(0, this.remoteQueue.length);
    this.activeRemoteCount = 0;
    for (const task of pending) task.resolve(0);
  }

  private startRemoteTask(task: QueuedRemoteTask): void {
    this.activeRemoteInFlight = true;
    void this.runRemoteTask(task);
  }

  private async runRemoteTask(task: QueuedRemoteTask): Promise<void> {
    let settledOk = false;
    let count = 0;
    let failure: unknown = null;
    try {
      const result =
        task.event.type === "delete"
          ? await this.applyRemoteDelete(task.event.annotationId as string, task.incoming)
          : await this.applyRemoteMutation(task.event, task.incoming);
      count = result.count;
      settledOk = true;
      if (!this.disposed && result.applied) this.onRemoteApplied?.();
    } catch (err) {
      failure = err;
      this.notifyRemoteError({
        reason: "apply-failed",
        message: err instanceof Error ? err.message : "Failed to apply remote annotation event.",
        eventType: task.event.type,
        annotationId: task.event.annotationId,
        cause: err,
      });
    }

    this.activeRemoteCount = Math.max(0, this.activeRemoteCount - 1);
    this.activeRemoteInFlight = false;
    if (this.disposed) {
      this.drainDisposedRemoteQueue();
    } else if (this.remoteQueue.length > 0) {
      const next = this.remoteQueue.shift();
      if (next) this.startRemoteTask(next);
    } else if (this.activeRemoteCount === 0 && this.pendingQueue.length > 0) {
      await this.flushPendingQueue();
    }

    if (settledOk) task.resolve(count);
    else task.reject(failure);
  }

  applyRemote(event: AnnotationSyncEvent): Promise<number> {
    if (this.disposed) return Promise.resolve(0);
    const validation = validateRemoteEvent(
      event,
      this.now(),
      this.maxFutureSkewMs,
      this.maxMessageBytes,
    );
    if (!validation.ok) {
      this.notifyRemoteError(validation.error);
      return Promise.resolve(0);
    }
    return new Promise<number>((resolve, reject) => {
      const task: QueuedRemoteTask = {
        event: validation.value.event,
        incoming: validation.value.incoming,
        resolve,
        reject,
      };
      this.activeRemoteCount += 1;
      if (this.activeRemoteInFlight) {
        this.remoteQueue.push(task);
      } else {
        this.startRemoteTask(task);
      }
    });
  }

  dispose(): void {
    if (!this.disposed) {
      this.cancelledCount += this.pendingQueue.length + this.preparingOps.size;
    }
    this.disposed = true;
    this.drainDisposedRemoteQueue();
    this.pendingQueue.length = 0;
    this.preparingOps.clear();
    this.tombstones.clear();
    this.versions.clear();
    this.births.clear();
    this.unsubscribe();
  }
}
