import type { Annotation } from "./annotation-types.js";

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
  importXfdf(xfdf: string): Promise<number>;
}

export class AnnotationCollabBridge {
  private readonly target: AnnotationSyncTarget;
  private readonly transport: AnnotationSyncTransport;
  private readonly author: string | null;
  private readonly onRemoteApplied?: () => void;
  private readonly unsubscribe: () => void;
  private applyingRemote = false;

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
    if (this.applyingRemote) return;
    const xfdf = await this.target.exportXfdf();
    this.transport.send({
      type,
      annotationId,
      xfdf,
      author: this.author,
      timestamp: new Date().toISOString(),
    });
  }

  async applyRemote(event: AnnotationSyncEvent): Promise<number> {
    this.applyingRemote = true;
    try {
      const count = await this.target.importXfdf(event.xfdf);
      this.onRemoteApplied?.();
      return count;
    } finally {
      this.applyingRemote = false;
    }
  }

  dispose(): void {
    this.unsubscribe();
  }
}
