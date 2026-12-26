export type WorkerTaskPriority = "high" | "normal" | "low";

export interface PoolWorkerLike {
  terminate?(): void;
  close?(): Promise<void> | void;
}

export interface WorkerPoolOptions<TWorker extends PoolWorkerLike> {
  size?: number;
  createWorker: (index: number) => TWorker;
  fallbackToSingle?: boolean;
  /** Optional upper bound on queued (non-running) tasks (#961). */
  maxQueueSize?: number;
}

export interface EnqueueTaskOptions {
  priority?: WorkerTaskPriority;
  signal?: AbortSignal;
  tag?: string;
}

export interface WorkerPoolStats {
  workerCount: number;
  busyWorkers: number;
  pendingCount: number;
  completedCount: number;
  cancelledCount: number;
  fallbackToSingle: boolean;
}

interface WorkerSlot<TWorker extends PoolWorkerLike> {
  worker: TWorker;
  busy: boolean;
}

interface QueuedTask<TWorker extends PoolWorkerLike> {
  id: number;
  priority: number;
  tag?: string;
  signal?: AbortSignal;
  onAbort?: () => void;
  run: (worker: TWorker) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

const PRIORITY_RANK: Record<WorkerTaskPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

function cleanupWorker(worker: PoolWorkerLike): Promise<void> | void {
  try {
    const closeResult = worker.close?.();
    if (closeResult && typeof (closeResult as Promise<void>).then === "function") {
      return (closeResult as Promise<void>)
        .catch(() => {
          // Ignore close errors during cleanup
        })
        .finally(() => {
          try {
            worker.terminate?.();
          } catch {
            // Ignore terminate errors during cleanup
          }
        });
    }
  } catch {
    // Ignore close errors during cleanup
  }
  try {
    worker.terminate?.();
  } catch {
    // Ignore terminate errors during cleanup
  }
}

function createAbortError(message: string): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function defaultPoolSize(): number {
  if (typeof navigator === "undefined" || typeof navigator.hardwareConcurrency !== "number") {
    return 2;
  }
  return Math.max(1, Math.min(4, navigator.hardwareConcurrency - 1));
}

export class PdfWorkerPool<TWorker extends PoolWorkerLike = PoolWorkerLike> {
  private readonly slots: WorkerSlot<TWorker>[] = [];
  private readonly queue: QueuedTask<TWorker>[] = [];
  private readonly fallbackToSingle: boolean;
  private readonly maxQueueSize?: number;
  private nextTaskId = 1;
  private completedCount = 0;
  private cancelledCount = 0;
  private disposed = false;

  constructor(options: WorkerPoolOptions<TWorker>) {
    if (options.maxQueueSize !== undefined) {
      this.maxQueueSize = Math.max(0, Math.floor(options.maxQueueSize));
    }
    const requested = Math.max(1, Math.floor(options.size ?? defaultPoolSize()));
    let fellBack = false;

    for (let i = 0; i < requested; i++) {
      try {
        this.slots.push({ worker: options.createWorker(i), busy: false });
      } catch (err) {
        if (options.fallbackToSingle !== false && this.slots.length > 0) {
          fellBack = true;
          this.terminateSlots(1);
          this.slots.length = 1;
          break;
        }
        this.terminateSlots(0);
        this.slots.length = 0;
        throw err;
      }
    }

    this.fallbackToSingle = fellBack || this.slots.length === 1;
  }

  enqueue<T>(task: (worker: TWorker) => Promise<T>, options?: EnqueueTaskOptions): Promise<T> {
    if (this.disposed) {
      return Promise.reject(createAbortError("Worker pool has been disposed"));
    }
    if (options?.signal?.aborted) {
      this.cancelledCount += 1;
      return Promise.reject(createAbortError("Worker task aborted before enqueue"));
    }
    const hasIdleWorker = this.slots.some((s) => !s.busy);
    if (
      !hasIdleWorker &&
      this.maxQueueSize !== undefined &&
      this.queue.length >= this.maxQueueSize
    ) {
      return Promise.reject(
        new Error(`Worker pool queue limit reached (${this.maxQueueSize} pending tasks).`),
      );
    }

    const priority = PRIORITY_RANK[options?.priority ?? "normal"];
    return new Promise<T>((resolve, reject) => {
      const entry: QueuedTask<TWorker> = {
        id: this.nextTaskId++,
        priority,
        tag: options?.tag,
        signal: options?.signal,
        run: task as (worker: TWorker) => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      };

      if (options?.signal) {
        const onAbort = () => {
          this.removeQueuedTask(entry.id, "Worker task aborted");
        };
        entry.onAbort = onAbort;
        options.signal.addEventListener("abort", onAbort, { once: true });
      }

      this.insertByPriority(entry);
      this.pump();
    });
  }

  cancelPending(tag?: string, reason?: Error): number {
    let removed = 0;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const task = this.queue[i];
      if (!task) continue;
      if (tag !== undefined && task.tag !== tag) continue;
      this.queue.splice(i, 1);
      this.detachAbortListener(task);
      this.cancelledCount += 1;
      removed += 1;
      task.reject(
        reason ?? createAbortError(tag ? `Cancelled tasks tagged "${tag}"` : "Task cancelled"),
      );
    }
    return removed;
  }

  getStats(): WorkerPoolStats {
    let busyWorkers = 0;
    for (const slot of this.slots) {
      if (slot.busy) busyWorkers += 1;
    }
    return {
      workerCount: this.slots.length,
      busyWorkers,
      pendingCount: this.queue.length,
      completedCount: this.completedCount,
      cancelledCount: this.cancelledCount,
      fallbackToSingle: this.fallbackToSingle,
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending();

    for (const slot of this.slots) {
      await cleanupWorker(slot.worker);
    }
    this.slots.length = 0;
  }

  private terminateSlots(startIndex: number): void {
    for (let i = startIndex; i < this.slots.length; i++) {
      const worker = this.slots[i]?.worker;
      if (!worker) continue;
      void cleanupWorker(worker);
    }
  }

  private insertByPriority(entry: QueuedTask<TWorker>): void {
    let idx = this.queue.length;
    for (let i = 0; i < this.queue.length; i++) {
      const current = this.queue[i];
      if (current && current.priority > entry.priority) {
        idx = i;
        break;
      }
    }
    this.queue.splice(idx, 0, entry);
  }

  private removeQueuedTask(taskId: number, message: string): void {
    const idx = this.queue.findIndex((item) => item.id === taskId);
    if (idx === -1) return;
    const [task] = this.queue.splice(idx, 1);
    if (!task) return;
    this.detachAbortListener(task);
    this.cancelledCount += 1;
    task.reject(createAbortError(message));
  }

  private detachAbortListener(task: QueuedTask<TWorker>): void {
    if (task.signal && task.onAbort) {
      task.signal.removeEventListener("abort", task.onAbort);
    }
  }

  private pump(): void {
    if (this.disposed) return;
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const next = this.queue.shift();
      if (!next) break;
      this.detachAbortListener(next);
      if (next.signal?.aborted) {
        this.cancelledCount += 1;
        next.reject(createAbortError("Worker task aborted before start"));
        continue;
      }
      this.runSlot(slot, next);
    }
  }

  // Publish the new capacity before a caller awaiting enqueue() can submit more work.
  private releaseSlot(slot: WorkerSlot<TWorker>): void {
    slot.busy = false;
    this.pump();
  }

  private runSlot(slot: WorkerSlot<TWorker>, task: QueuedTask<TWorker>): void {
    slot.busy = true;
    Promise.resolve()
      .then(() => task.run(slot.worker))
      .then(
        (result) => {
          this.completedCount += 1;
          this.releaseSlot(slot);
          task.resolve(result);
        },
        (err) => {
          this.releaseSlot(slot);
          task.reject(err);
        },
      );
  }
}
