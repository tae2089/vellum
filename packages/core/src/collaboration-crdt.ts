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

/**
 * Deterministic Last-Write-Wins (LWW) Element-Set CRDT map for collaborative
 * annotations with tombstones (#743, #843). Guarantees commutative, associative,
 * and idempotent convergence across replicas without leaking mutable payload refs.
 */
export class LwwAnnotationMap<T = Record<string, unknown>> {
  private readonly records = new Map<string, CrdtAnnotationRecord<T>>();

  constructor(private readonly replicaId: string) {}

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

  /** Applies a remote record; returns `true` when it supersedes the local state. */
  applyRemote(remote: CrdtAnnotationRecord<T>): boolean {
    const existing = this.records.get(remote.id);
    if (!existing || compareLwwClocks(remote.clock, existing.clock) > 0) {
      this.records.set(remote.id, cloneRecord(remote));
      return true;
    }
    return false;
  }

  /** Merges a full snapshot from another replica into this map. */
  merge(remotes: readonly CrdtAnnotationRecord<T>[]): number {
    let applied = 0;
    for (const r of remotes) {
      if (this.applyRemote(r)) applied += 1;
    }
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
