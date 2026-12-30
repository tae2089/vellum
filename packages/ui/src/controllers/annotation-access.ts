import {
  type Annotation,
  type AnnotationPermissionConfig,
  canEditAnnotation,
  type RedactionResult,
  type VellumEngine,
} from "@vellum-sdk/core";
import type { AnnotationController } from "./annotation-controller.js";
import { type PermissionHost, viewerPermissions } from "./viewer-permissions.js";

// Host properties can change just before a command in the same event handler.
export function viewerAnnotationPermissions(
  host: AnnotationPermissionConfig & PermissionHost,
): AnnotationPermissionConfig {
  return {
    get currentUser() {
      return host.currentUser?.trim() ? host.currentUser : null;
    },
    get readOnly() {
      return host.readOnly || !viewerPermissions(host).canAnnotate;
    },
    get restrictToOwnAuthor() {
      return host.restrictToOwnAuthor;
    },
  };
}

// History and XFDF imports can replace annotations whose authors are unknown before execution.
export function canEditAllAnnotations(permissions: AnnotationPermissionConfig = {}): boolean {
  return !permissions.readOnly && !permissions.restrictToOwnAuthor;
}

export function canApplyRedactions(
  pending: readonly Annotation[],
  permissions: AnnotationPermissionConfig,
): boolean {
  return pending.length > 0 && pending.every((a) => canEditAnnotation(a, permissions));
}

export function canDeleteSelected(controller: AnnotationController): boolean {
  const { selectedId, annotations, permissions } = controller;
  if (!selectedId) return false;
  const target = annotations.find((a) => a.id === selectedId);
  return !!target && canEditAnnotation(target, permissions);
}

// Only our own edits may advance the revision during a redaction and its mark removals.
export function redactionSnapshot(engine: VellumEngine) {
  const revision = engine.getEditRevision?.();
  return (ownEdits = 0) =>
    !engine.getState?.().loading &&
    !engine.getPendingEdits?.() &&
    (revision === undefined || engine.getEditRevision() === revision + ownEdits);
}

const editsByResult = new WeakMap<RedactionResult, number>();

/** How many edits `applyApprovedRedactions` made: the redaction and the marks it removed itself. */
export const ownRedactionEdits = (result: RedactionResult) => editsByResult.get(result) ?? 0;

export async function applyApprovedRedactions(
  engine: VellumEngine,
  pending: Annotation[],
  current: (ownEdits: number, mark: Annotation) => boolean,
) {
  const result = await engine.applyRedactions(
    pending.map(({ pageIndex, rect }) => ({ pageIndex, rect })),
  );
  let edits = 1;
  editsByResult.set(result, edits);
  if (result.appliedRegions < pending.length) return result;
  // The PDF engine drops the marks along with the content; other adapters may keep them.
  const left = new Set((await engine.listAnnotations()).map((a) => a.id));
  for (const annot of pending) {
    if (!left.has(annot.id)) continue;
    if (!current(edits, annot) || !(await engine.removeAnnotation(annot.id))) break;
    editsByResult.set(result, ++edits);
  }
  return result;
}
