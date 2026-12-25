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
  if (!annotation.author || !config.currentUser) return false;
  return annotation.author.trim().toLowerCase() === config.currentUser.trim().toLowerCase();
}

export type AnnotationSyncEventType = "add" | "update" | "delete" | "import";

export interface AnnotationSyncEvent {
  type: AnnotationSyncEventType;
  annotationId?: string;
  xfdf: string;
  author: string | null;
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

function scopeXfdfForMutation(
  xfdf: string,
  annotationId: string | undefined,
  tombstones: ReadonlySet<string>,
): string {
  const parsed = parseAnnotElements(xfdf);
  if (!parsed) return xfdf;
  if (annotationId) {
    const match = parsed.elements.filter((el) => el.id === annotationId);
    if (match.length > 0) {
      return `${parsed.prefix}${match.map((el) => el.raw).join("")}${parsed.suffix}`;
    }
  }
  if (tombstones.size === 0) return xfdf;
  const kept = parsed.elements.filter((el) => !el.id || !tombstones.has(el.id));
  return `${parsed.prefix}${kept.map((el) => el.raw).join("")}${parsed.suffix}`;
}

export class AnnotationCollabBridge {
  private readonly target: AnnotationSyncTarget;
  private readonly transport: AnnotationSyncTransport;
  private readonly author: string | null;
  private readonly onRemoteApplied?: () => void;
  private readonly unsubscribe: () => void;
  private activeRemoteCount = 0;
  private disposed = false;
  private readonly tombstones = new Set<string>();
  private readonly pendingQueue: Array<{ type: AnnotationSyncEventType; annotationId?: string }> =
    [];

  constructor(
    target: AnnotationSyncTarget,
    transport: AnnotationSyncTransport,
    options?: { author?: string | null; onRemoteApplied?: () => void },
  ) {
    this.target = target;
    this.transport = transport;
    this.author = options?.author ?? null;
    this.onRemoteApplied = options?.onRemoteApplied;
    this.unsubscribe = this.transport.onReceive((event) => {
      void this.applyRemote(event);
    });
  }

  async broadcast(type: AnnotationSyncEventType, annotationId?: string): Promise<void> {
    if (this.disposed) return;
    if (type === "delete" && annotationId) this.tombstones.add(annotationId);
    else if (type === "add" && annotationId) this.tombstones.delete(annotationId);
    if (this.activeRemoteCount > 0) {
      this.pendingQueue.push({ type, annotationId });
      return;
    }
    const xfdf = await this.target.exportXfdf();
    if (this.disposed) return;
    this.transport.send({
      type,
      annotationId,
      xfdf,
      author: this.author,
      timestamp: new Date().toISOString(),
    });
  }

  private async applyRemoteDelete(event: AnnotationSyncEvent): Promise<number> {
    const id = event.annotationId;
    if (id) {
      this.tombstones.add(id);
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

  private async flushPendingQueue(): Promise<void> {
    while (!this.disposed && this.activeRemoteCount === 0 && this.pendingQueue.length > 0) {
      const pending = this.pendingQueue.shift();
      if (!pending) break;
      await this.broadcast(pending.type, pending.annotationId);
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
        if (event.type === "add" && event.annotationId) {
          this.tombstones.delete(event.annotationId);
        }
        const scoped = scopeXfdfForMutation(event.xfdf, event.annotationId, this.tombstones);
        count = await this.target.importXfdf(scoped, { mode: "merge" });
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
    this.disposed = true;
    this.pendingQueue.length = 0;
    this.tombstones.clear();
    this.unsubscribe();
  }
}
