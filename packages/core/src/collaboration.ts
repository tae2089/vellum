import type { Annotation } from "./annotation-types.js";
import type { ImportXfdfOptions } from "./types.js";

export interface AnnotationPermissionConfig {
  currentUser?: string | null;
  readOnly?: boolean;
  restrictToOwnAuthor?: boolean;
}

export function canCreateAnnotation(config: AnnotationPermissionConfig): boolean {
  return !config.readOnly;
}

export function canEditAnnotation(
  annotation: Pick<Annotation, "author">,
  config: AnnotationPermissionConfig,
): boolean {
  if (config.readOnly) return false;
  if (!config.restrictToOwnAuthor) return true;
  const user = config.currentUser?.trim();
  return !!user && annotation.author?.trim().toLowerCase() === user.toLowerCase();
}

export type AnnotationSyncEventType = "add" | "update" | "delete" | "import";

export interface AnnotationSyncEvent {
  type: AnnotationSyncEventType;
  annotationId?: string;
  xfdf: string;
  author: string | null;
  peerId?: string;
  timestamp: string;
}

export interface AnnotationSyncTransport {
  send(event: AnnotationSyncEvent): void;
  onReceive(handler: (event: AnnotationSyncEvent) => void): () => void;
}

export interface AnnotationSyncTarget {
  exportXfdf(): Promise<string>;
  importXfdf(xfdf: string, options?: ImportXfdfOptions): Promise<number>;
  removeAnnotation?(id: string): Promise<boolean>;
}

/**
 * Privacy-safe, per-connection local sync counters (#1257).
 *
 * Excludes annotation IDs, content/XFDF, author names, and peer identifiers.
 * `handedOffCount` tracks calls passed to `transport.send()` without throwing;
 * it does NOT represent server acknowledgment or persistence.
 */
export interface AnnotationSyncPendingStatus {
  /** Local operations queued while remote updates are being applied (#443). */
  queuedCount: number;
  /** Local operations currently preparing payloads (`exportXfdf()`) before transport handoff. */
  preparingCount: number;
  /** Total local operations not yet handed off (`queuedCount + preparingCount`). */
  unsentCount: number;
  /** True when `unsentCount > 0`. */
  hasUnsentChanges: boolean;
  /** Operations passed to `transport.send()` without throwing (NOT server ack). */
  handedOffCount: number;
  /** Operations that failed during `exportXfdf()` or synchronous `transport.send()`. */
  failedCount: number;
  /** Operations cancelled by `dispose()` before transport handoff (#524). */
  cancelledCount: number;
  /** Whether this bridge connection has been disposed. */
  disposed: boolean;
}

const ANNOTS_BLOCK_RE = /<annots(?:\s[^>]*)?>([\s\S]*?)<\/annots>/i;
const EMPTY_ANNOTS_RE = /<annots(?:\s[^>]*)?\/>/i;
const ANNOT_EL_RE = /<([a-zA-Z][\w:-]*)(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/\1>)/g;

function extractAnnotId(attrs: string): string | null {
  const nameMatch = /\bname\s*=\s*"([^"]+)"/.exec(attrs) ?? /\bname\s*=\s*'([^']+)'/.exec(attrs);
  if (nameMatch?.[1]) return nameMatch[1];
  const idMatch = /\bid\s*=\s*"([^"]+)"/.exec(attrs) ?? /\bid\s*=\s*'([^']+)'/.exec(attrs);
  return idMatch?.[1] ?? null;
}

function parseAnnotElements(xfdf: string): {
  prefix: string;
  suffix: string;
  elements: Array<{ id: string | null; raw: string }>;
} | null {
  const match = ANNOTS_BLOCK_RE.exec(xfdf);
  if (match && match.index !== undefined) {
    const inner = match[1] ?? "";
    const openEnd = match[0].indexOf(">") + 1;
    const closeStart = match[0].lastIndexOf("</");
    const prefix = xfdf.slice(0, match.index) + match[0].slice(0, openEnd);
    const suffix = match[0].slice(closeStart) + xfdf.slice(match.index + match[0].length);
    const elements: Array<{ id: string | null; raw: string }> = [];
    for (const elMatch of inner.matchAll(ANNOT_EL_RE)) {
      elements.push({ id: extractAnnotId(elMatch[2] ?? ""), raw: elMatch[0] });
    }
    return { prefix, suffix, elements };
  }
  const emptyMatch = EMPTY_ANNOTS_RE.exec(xfdf);
  if (emptyMatch && emptyMatch.index !== undefined) {
    return {
      prefix: `${xfdf.slice(0, emptyMatch.index)}<annots>`,
      suffix: `</annots>${xfdf.slice(emptyMatch.index + emptyMatch[0].length)}`,
      elements: [],
    };
  }
  return null;
}

function filterOutIds(xfdf: string, idsToRemove: ReadonlySet<string>): string | null {
  const parsed = parseAnnotElements(xfdf);
  if (!parsed) return null;
  const kept = parsed.elements.filter((el) => !el.id || !idsToRemove.has(el.id));
  return `${parsed.prefix}${kept.map((el) => el.raw).join("")}${parsed.suffix}`;
}

interface VersionStamp {
  timestamp: string;
  author: string;
  peerId: string;
  deleted: boolean;
}

let nextAutoPeerSeq = 1;

function toVersionStamp(event: AnnotationSyncEvent, fallbackPeerId: string): VersionStamp {
  return {
    timestamp: event.timestamp,
    author: event.author ?? "",
    peerId: event.peerId ?? fallbackPeerId,
    deleted: event.type === "delete",
  };
}

function compareTimestamp(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareVersion(a: VersionStamp, b: VersionStamp): number {
  const tsCmp = compareTimestamp(a.timestamp, b.timestamp);
  if (tsCmp !== 0) return tsCmp;
  if (a.author !== b.author) return a.author < b.author ? -1 : 1;
  if (a.peerId !== b.peerId) return a.peerId < b.peerId ? -1 : 1;
  return 0;
}

function scopeXfdfForMutation(
  xfdf: string,
  annotationId: string | undefined,
  tombstones: ReadonlyMap<string, VersionStamp>,
  versions: ReadonlyMap<string, VersionStamp>,
  incoming: VersionStamp,
  eventType: AnnotationSyncEventType,
): { xfdf: string; emptyAfterFilter: boolean; keptIds: string[] } {
  const parsed = parseAnnotElements(xfdf);
  if (!parsed) return { xfdf, emptyAfterFilter: false, keptIds: [] };
  if (annotationId) {
    const match = parsed.elements.filter((el) => el.id === annotationId);
    if (match.length > 0) {
      return {
        xfdf: `${parsed.prefix}${match.map((el) => el.raw).join("")}${parsed.suffix}`,
        emptyAfterFilter: false,
        keptIds: match.map((el) => el.id).filter((id): id is string => Boolean(id)),
      };
    }
  }
  if (parsed.elements.length === 0) return { xfdf, emptyAfterFilter: false, keptIds: [] };
  const kept = parsed.elements.filter((el) => {
    if (!el.id) return true;
    const tomb = tombstones.get(el.id);
    if (tomb) {
      if (eventType === "update") return false;
      if (compareVersion(incoming, tomb) <= 0) return false;
    }
    const ver = versions.get(el.id);
    return !ver || compareVersion(incoming, ver) >= 0;
  });
  if (kept.length === 0) return { xfdf: "", emptyAfterFilter: true, keptIds: [] };
  return {
    xfdf: `${parsed.prefix}${kept.map((el) => el.raw).join("")}${parsed.suffix}`,
    emptyAfterFilter: false,
    keptIds: kept.map((el) => el.id).filter((id): id is string => Boolean(id)),
  };
}

export class AnnotationCollabBridge {
  private readonly target: AnnotationSyncTarget;
  private readonly transport: AnnotationSyncTransport;
  private readonly author: string | null;
  private readonly peerId: string;
  private readonly onRemoteApplied?: () => void;
  private readonly unsubscribe: () => void;
  private activeRemoteCount = 0;
  private disposed = false;
  private readonly tombstones = new Map<string, VersionStamp>();
  private readonly versions = new Map<string, VersionStamp>();
  private readonly pendingQueue: Array<{ type: AnnotationSyncEventType; annotationId?: string }> =
    [];
  private readonly preparingOps = new Set<object>();
  private handedOffCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;

  constructor(
    target: AnnotationSyncTarget,
    transport: AnnotationSyncTransport,
    options?: { author?: string | null; peerId?: string; onRemoteApplied?: () => void },
  ) {
    this.target = target;
    this.transport = transport;
    this.author = options?.author ?? null;
    this.peerId = options?.peerId ?? `peer-${nextAutoPeerSeq++}`;
    this.onRemoteApplied = options?.onRemoteApplied;
    this.unsubscribe = this.transport.onReceive((event) => {
      void this.applyRemote(event);
    });
  }

  private recordLocalVersion(
    type: AnnotationSyncEventType,
    annotationId: string | undefined,
    timestamp: string,
  ): void {
    if (!annotationId) return;
    const stamp: VersionStamp = {
      timestamp,
      author: this.author ?? "",
      peerId: this.peerId,
      deleted: type === "delete",
    };
    this.versions.set(annotationId, stamp);
    if (type === "delete") this.tombstones.set(annotationId, stamp);
    else if (type === "add") this.tombstones.delete(annotationId);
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
    const timestamp = new Date().toISOString();
    this.recordLocalVersion(type, annotationId, timestamp);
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

  private async applyRemoteDelete(event: AnnotationSyncEvent): Promise<number> {
    const id = event.annotationId;
    const stamp = toVersionStamp(event, "");
    if (id) {
      this.tombstones.set(id, stamp);
      this.versions.set(id, stamp);
      if (this.target.removeAnnotation) {
        return (await this.target.removeAnnotation(id)) ? 1 : 0;
      }
      const localXfdf = await this.target.exportXfdf();
      const filtered = filterOutIds(localXfdf, new Set([id]));
      if (filtered !== null) {
        return this.target.importXfdf(filtered, { mode: "replace" });
      }
    }
    return this.target.importXfdf(event.xfdf, { mode: "replace" });
  }

  private shouldRejectSingleEvent(event: AnnotationSyncEvent, incoming: VersionStamp): boolean {
    const id = event.annotationId;
    if (!id) return false;
    const tomb = this.tombstones.get(id);
    if (tomb) {
      if (event.type === "update") return true;
      if (compareVersion(incoming, tomb) <= 0) return true;
      if (event.type === "add") this.tombstones.delete(id);
    }
    const localVer = this.versions.get(id);
    return Boolean(localVer && compareVersion(incoming, localVer) < 0);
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

  async applyRemote(event: AnnotationSyncEvent): Promise<number> {
    if (this.disposed) return 0;
    this.activeRemoteCount += 1;
    try {
      let count = 0;
      if (event.type === "delete") {
        count = await this.applyRemoteDelete(event);
      } else {
        const incoming = toVersionStamp(event, "");
        if (this.shouldRejectSingleEvent(event, incoming)) return 0;
        const scoped = scopeXfdfForMutation(
          event.xfdf,
          event.annotationId,
          this.tombstones,
          this.versions,
          incoming,
          event.type,
        );
        if (scoped.emptyAfterFilter) return 0;
        count = await this.target.importXfdf(scoped.xfdf, { mode: "merge" });
        // Record versions for every annotation ID applied by single or bulk import (#1337).
        if (event.annotationId) this.versions.set(event.annotationId, incoming);
        for (const id of scoped.keptIds) {
          this.versions.set(id, incoming);
        }
      }
      if (!this.disposed) this.onRemoteApplied?.();
      return count;
    } finally {
      this.activeRemoteCount = Math.max(0, this.activeRemoteCount - 1);
      if (!this.disposed && this.activeRemoteCount === 0 && this.pendingQueue.length > 0) {
        await this.flushPendingQueue();
      }
    }
  }

  dispose(): void {
    if (!this.disposed) {
      this.cancelledCount += this.pendingQueue.length + this.preparingOps.size;
    }
    this.disposed = true;
    this.pendingQueue.length = 0;
    this.preparingOps.clear();
    this.tombstones.clear();
    this.versions.clear();
    this.unsubscribe();
  }
}
