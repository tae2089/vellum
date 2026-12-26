import type { Annotation } from "./annotation-types.js";

/** Counts unapplied redaction mark annotations (#986). */
export function countPendingRedactions(annotations: readonly Annotation[]): number {
  let count = 0;
  for (const a of annotations) {
    if (a.kind.type === "redact" && !a.kind.applied) count += 1;
  }
  return count;
}

export type PendingRedactionExportKind = "save" | "flatten" | "extract" | "print" | "xfdf";

export interface PendingRedactionsEventDetail {
  count: number;
  action: PendingRedactionExportKind;
}

/**
 * Dispatches a cancelable `vellum-pending-redactions` event so host apps can intercept
 * save/export/print when unapplied redaction marks exist (#986).
 * Returns `false` when canceled by a host listener.
 */
export function notifyPendingRedactions(
  host: EventTarget | null | undefined,
  annotations: readonly Annotation[],
  action: PendingRedactionExportKind,
): boolean {
  const count = countPendingRedactions(annotations);
  if (count === 0 || !host) return true;
  const event = new CustomEvent<PendingRedactionsEventDetail>("vellum-pending-redactions", {
    detail: { count, action },
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  return host.dispatchEvent(event);
}
