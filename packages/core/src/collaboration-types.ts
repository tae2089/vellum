import type { Annotation } from "./annotation-types.js";
import type { AnnotationRemoteError } from "./collaboration-validation.js";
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

export interface AnnotationCollabBridgeOptions {
  author?: string | null;
  peerId?: string;
  onRemoteApplied?: () => void;
  onRemoteError?: (error: AnnotationRemoteError) => void;
  maxFutureSkewMs?: number;
  maxMessageBytes?: number;
  maxHistorySize?: number;
  now?: () => number;
}
