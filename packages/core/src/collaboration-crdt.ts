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

/** Strict total order over LWW clocks (timestamp, then lexicographic `replicaId`). */
export function compareLwwClocks(a: LwwClock, b: LwwClock): number {
  if (a.timestamp !== b.timestamp) return a.timestamp < b.timestamp ? -1 : 1;
  if (a.replicaId === b.replicaId) return 0;
  return a.replicaId < b.replicaId ? -1 : 1;
}

function clonePayload<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (typeof structuredClone === "function") return structuredClone(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneRecord<T>(rec: CrdtAnnotationRecord<T>): CrdtAnnotationRecord<T> {
  return { ...rec, clock: { ...rec.clock }, payload: clonePayload(rec.payload) };
}

export const MAX_CRDT_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
export const MAX_CRDT_PAYLOAD_BYTES = 256 * 1024;
export const MAX_CRDT_ID_LENGTH = 256;

export interface CrdtMergeReport {
  applied: number;
  rejected: number;
}

function isValidRemoteRecord<T>(remote: CrdtAnnotationRecord<T>, nowMs: number): boolean {
  if (!remote || typeof remote !== "object") return false;
  if (
    typeof remote.id !== "string" ||
    remote.id.length === 0 ||
    remote.id.length > MAX_CRDT_ID_LENGTH
  ) {
    return false;
  }
  if (typeof remote.deleted !== "boolean") return false;
  const clock = remote.clock;
  if (!clock || typeof clock !== "object") return false;
  if (
    typeof clock.replicaId !== "string" ||
    clock.replicaId.length === 0 ||
    clock.replicaId.length > MAX_CRDT_ID_LENGTH
  ) {
    return false;
  }
  if (
    typeof clock.timestamp !== "number" ||
    !Number.isFinite(clock.timestamp) ||
    !Number.isInteger(clock.timestamp) ||
    clock.timestamp < 0 ||
    clock.timestamp > nowMs + MAX_CRDT_FUTURE_SKEW_MS
  ) {
    return false;
  }
  try {
    const size = JSON.stringify(remote.payload ?? null).length;
    if (size > MAX_CRDT_PAYLOAD_BYTES) return false;
  } catch {
    return false;
  }
  return true;
}

/**
 * Deterministic Last-Write-Wins (LWW) Element-Set CRDT map for collaborative
 * annotations with tombstones (#743, #843, #948).
 */
export class LwwAnnotationMap<T = Record<string, unknown>> {
  private readonly records = new Map<string, CrdtAnnotationRecord<T>>();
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
    return cloneRecord(rec);
  }

  remove(id: string, timestamp = Date.now()): CrdtAnnotationRecord<T> | null {
    const prev = this.records.get(id);
    if (!prev) return null;
    const nextTs = Math.max(timestamp, prev.clock.timestamp + 1);
    const tombstone: CrdtAnnotationRecord<T> = {
      id,
      clock: { timestamp: nextTs, replicaId: this.replicaId },
      deleted: true,
      payload: clonePayload(prev.payload),
    };
    this.records.set(id, tombstone);
    return cloneRecord(tombstone);
  }

  /** Applies a validated remote record; returns `true` when it supersedes the local state (#948). */
  applyRemote(remote: CrdtAnnotationRecord<T>, nowMs = Date.now()): boolean {
    if (!isValidRemoteRecord(remote, nowMs)) return false;
    const existing = this.records.get(remote.id);
    if (!existing || compareLwwClocks(remote.clock, existing.clock) > 0) {
      this.records.set(remote.id, cloneRecord(remote));
      return true;
    }
    return false;
  }

  /** Merges a full snapshot from another replica into this map, tracking rejected records (#948). */
  merge(remotes: readonly CrdtAnnotationRecord<T>[], nowMs = Date.now()): number {
    let applied = 0;
    let rejected = 0;
    for (const r of remotes) {
      if (!isValidRemoteRecord(r, nowMs)) {
        rejected += 1;
        continue;
      }
      if (this.applyRemote(r, nowMs)) applied += 1;
    }
    this.lastRejectedCount = rejected;
    return applied;
  }

  get(id: string): CrdtAnnotationRecord<T> | undefined {
    const rec = this.records.get(id);
    return rec && !rec.deleted ? cloneRecord(rec) : undefined;
  }

  /** Returns all live (non-deleted) annotation records sorted by ID. */
  values(): CrdtAnnotationRecord<T>[] {
    return [...this.records.values()]
      .filter((r) => !r.deleted)
      .map(cloneRecord)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Exports all records including tombstones for replica synchronization. */
  snapshot(): CrdtAnnotationRecord<T>[] {
    return [...this.records.values()].map(cloneRecord).sort((a, b) => a.id.localeCompare(b.id));
  }
}
