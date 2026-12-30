import {
  type Annotation,
  type AnnotationPermissionConfig,
  canEditAnnotation,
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

export async function applyApprovedRedactions(
  engine: VellumEngine,
  pending: Annotation[],
  current: (ownEdits: number, mark: Annotation) => boolean,
) {
  const result = await engine.applyRedactions(
    pending.map(({ pageIndex, rect }) => ({ pageIndex, rect })),
  );
  if (result.appliedRegions < pending.length) return result;
  for (const [index, annot] of pending.entries()) {
    if (!current(1 + index, annot) || !(await engine.removeAnnotation(annot.id))) break;
  }
  return result;
}
