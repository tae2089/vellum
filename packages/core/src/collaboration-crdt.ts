export interface LwwClock {
  timestamp: number;
  replicaId: string;
}

export interface CrdtAnnotationRecord<T = Record<string, unknown>> {
  id: string;
  clock: LwwClock;
  deleted: boolean;
  payload: T;
}

/**
 * Tombstone-only CRDT sync record omitting deleted annotation body text (#1256).
 * Carries only the identifier, LWW clock metadata, and `deleted: true` marker.
 */
export interface CrdtTombstoneRecord {
  id: string;
  clock: LwwClock;
  deleted: true;
}

export type CrdtSyncRecord<T = Record<string, unknown>> =
  CrdtAnnotationRecord<T> | CrdtTombstoneRecord;

export interface CrdtSnapshotOptions {
  /**
   * When `true`, newly generated snapshots emit deleted records without `payload`
   * (`{ id, clock, deleted: true }`). Living records retain their full `payload`.
   * Defaults to `false` to preserve legacy snapshot compatibility.
   */
  omitDeletedPayload?: boolean;
}

/** IDs are compared by UTF-16 code units, without locale collation or normalization. */
function compareIds(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Strict total order over LWW clocks (timestamp, then lexicographic `replicaId`). */
export function compareLwwClocks(a: LwwClock, b: LwwClock): number {
  if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1;
  return compareIds(a.replicaId, b.replicaId);
}

function cloneClock(clock: LwwClock): LwwClock {
  return { timestamp: clock.timestamp, replicaId: clock.replicaId };
}

function clonePayload<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function hasDefinedPayload<T>(rec: CrdtSyncRecord<T>): rec is CrdtAnnotationRecord<T> {
  return Object.hasOwn(rec, "payload") && (rec as { payload?: unknown }).payload !== undefined;
}

/** Returns `true` when a sync record is a deleted tombstone without a `payload` field (#1256). */
export function isTombstoneOnlyRecord<T>(record: CrdtSyncRecord<T>): record is CrdtTombstoneRecord {
  return record.deleted === true && !hasDefinedPayload(record);
}

function cloneRecord<T>(rec: CrdtSyncRecord<T>): CrdtSyncRecord<T> {
  if (isTombstoneOnlyRecord(rec)) {
    return { id: rec.id, clock: cloneClock(rec.clock), deleted: true };
  }
  return {
    id: rec.id,
    clock: cloneClock(rec.clock),
    deleted: rec.deleted,
    payload: clonePayload((rec as CrdtAnnotationRecord<T>).payload),
  };
}

/**
 * Converts a legacy or mixed CRDT snapshot into the tombstone-only format (#1256).
 * Applies only to the returned snapshot copy; previously stored artifacts are untouched.
 */
export function toTombstoneSnapshot<T>(records: readonly CrdtSyncRecord<T>[]): CrdtSyncRecord<T>[] {
  return records
    .map((rec) =>
      rec.deleted
        ? ({ id: rec.id, clock: cloneClock(rec.clock), deleted: true } as CrdtTombstoneRecord)
        : cloneRecord(rec),
    )
    .sort((a, b) => compareIds(a.id, b.id));
}

export const MAX_CRDT_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
export const MAX_CRDT_PAYLOAD_BYTES = 256 * 1024;
export const MAX_CRDT_ID_LENGTH = 256;

export interface CrdtMergeReport {
  applied: number;
  rejected: number;
}

function isValidClock(clock: unknown, nowMs: number): clock is LwwClock {
  if (!clock || typeof clock !== "object") return false;
  const candidate = clock as Partial<LwwClock>;
  if (
    typeof candidate.replicaId !== "string" ||
    candidate.replicaId.length === 0 ||
    candidate.replicaId.length > MAX_CRDT_ID_LENGTH
  ) {
    return false;
  }
  return (
    typeof candidate.timestamp === "number" &&
    Number.isFinite(candidate.timestamp) &&
    Number.isInteger(candidate.timestamp) &&
    candidate.timestamp >= 0 &&
    candidate.timestamp <= nowMs + MAX_CRDT_FUTURE_SKEW_MS
  );
}

const textEncoder = new TextEncoder();

function isValidRemotePayload<T>(remote: CrdtSyncRecord<T>): boolean {
  if (isTombstoneOnlyRecord(remote)) return true;
  try {
    const payload = (remote as { payload?: unknown }).payload ?? null;
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_CRDT_PAYLOAD_BYTES) return false;
    if (serialized.length * 3 <= MAX_CRDT_PAYLOAD_BYTES) return true;
    return textEncoder.encode(serialized).byteLength <= MAX_CRDT_PAYLOAD_BYTES;
  } catch {
    return false;
  }
}

function isValidRemoteRecord<T>(remote: CrdtSyncRecord<T>, nowMs: number): boolean {
  if (!remote || typeof remote !== "object") return false;
  if (
    typeof remote.id !== "string" ||
    remote.id.length === 0 ||
    remote.id.length > MAX_CRDT_ID_LENGTH
  ) {
    return false;
  }
  if (typeof remote.deleted !== "boolean") return false;
  if (!isValidClock(remote.clock, nowMs)) return false;
  return isValidRemotePayload(remote);
}

/**
 * Deterministic Last-Write-Wins (LWW) Element-Set CRDT map for collaborative
 * annotations with tombstones (#743, #843, #948, #1256).
 */
export class LwwAnnotationMap<T = Record<string, unknown>> {
  private readonly records = new Map<string, CrdtSyncRecord<T>>();
  private lastRejectedCount = 0;

  constructor(private readonly replicaId: string) {}

  getLastRejectedCount(): number {
    return this.lastRejectedCount;
  }

  upsert(id: string, payload: T, timestamp = Date.now()): CrdtAnnotationRecord<T> {
    const prev = this.records.get(id);
    const nextTs = prev ? Math.max(timestamp, prev.clock.timestamp + 1) : timestamp;
    const rec: CrdtAnnotationRecord<T> = {
      id,
      clock: { timestamp: nextTs, replicaId: this.replicaId },
      deleted: false,
      payload: clonePayload(payload),
    };
    this.records.set(id, rec);
    return cloneRecord(rec) as CrdtAnnotationRecord<T>;
  }

  remove(id: string, timestamp = Date.now()): CrdtAnnotationRecord<T> | null {
    const prev = this.records.get(id);
    if (!prev) return null;
    const nextTs = Math.max(timestamp, prev.clock.timestamp + 1);
    const clock: LwwClock = { timestamp: nextTs, replicaId: this.replicaId };
    if (isTombstoneOnlyRecord(prev)) {
      const tombstone: CrdtTombstoneRecord = { id, clock, deleted: true };
      this.records.set(id, tombstone);
      return cloneRecord(tombstone) as CrdtAnnotationRecord<T>;
    }
    const tombstone: CrdtAnnotationRecord<T> = {
      id,
      clock,
      deleted: true,
      payload: clonePayload(prev.payload),
    };
    this.records.set(id, tombstone);
    return cloneRecord(tombstone) as CrdtAnnotationRecord<T>;
  }

  private applyValidatedRemote(remote: CrdtSyncRecord<T>): boolean {
    const existing = this.records.get(remote.id);
    if (!existing || compareLwwClocks(remote.clock, existing.clock) > 0) {
      this.records.set(remote.id, cloneRecord(remote));
      return true;
    }
    return false;
  }

  /** Applies a validated remote record (legacy or tombstone-only); returns `true` when it supersedes local state (#948, #1256). */
  applyRemote(remote: CrdtSyncRecord<T>, nowMs = Date.now()): boolean {
    if (!isValidRemoteRecord(remote, nowMs)) {
      this.lastRejectedCount = 1;
      return false;
    }
    this.lastRejectedCount = 0;
    return this.applyValidatedRemote(remote);
  }

  /** Merges a full snapshot (legacy or tombstone-only) into this map, tracking rejected records (#948, #1256). */
  merge(remotes: readonly CrdtSyncRecord<T>[], nowMs = Date.now()): number {
    let applied = 0;
    let rejected = 0;
    for (const r of remotes) {
      if (!isValidRemoteRecord(r, nowMs)) {
        rejected += 1;
        continue;
      }
      if (this.applyValidatedRemote(r)) applied += 1;
    }
    this.lastRejectedCount = rejected;
    return applied;
  }

  get(id: string): CrdtAnnotationRecord<T> | undefined {
    const rec = this.records.get(id);
    return rec && !rec.deleted ? (cloneRecord(rec) as CrdtAnnotationRecord<T>) : undefined;
  }

  /** Returns all live (non-deleted) records in lexicographic ID order. */
  values(): CrdtAnnotationRecord<T>[] {
    return [...this.records.values()]
      .filter((r): r is CrdtAnnotationRecord<T> => !r.deleted)
      .map((r) => cloneRecord(r) as CrdtAnnotationRecord<T>)
      .sort((a, b) => compareIds(a.id, b.id));
  }

  /**
   * Exports all records in lexicographic ID order for replica synchronization.
   * Pass `{ omitDeletedPayload: true }` to emit tombstone-only deleted entries
   * without `payload` body text (#1256).
   */
  snapshot(): CrdtAnnotationRecord<T>[];
  snapshot(options: { omitDeletedPayload?: false }): CrdtAnnotationRecord<T>[];
  snapshot(options: { omitDeletedPayload: true }): CrdtSyncRecord<T>[];
  snapshot(options?: CrdtSnapshotOptions): CrdtSyncRecord<T>[];
  snapshot(options?: CrdtSnapshotOptions): CrdtSyncRecord<T>[] {
    const omitDeleted = options?.omitDeletedPayload === true;
    return [...this.records.values()]
      .map((rec) =>
        omitDeleted && rec.deleted
          ? ({ id: rec.id, clock: cloneClock(rec.clock), deleted: true } as CrdtTombstoneRecord)
          : cloneRecord(rec),
      )
      .sort((a, b) => compareIds(a.id, b.id));
  }
}
