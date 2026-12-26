import { type Annotation, type AnnotationPermissionConfig, canEditAnnotation } from "@vellum/core";
import type { AnnotationController } from "./annotation-controller.js";

// Host properties can change just before a command in the same event handler.
export function viewerAnnotationPermissions(
  host: AnnotationPermissionConfig,
): AnnotationPermissionConfig {
  return {
    get currentUser() {
      return host.currentUser?.trim() ? host.currentUser : null;
    },
    get readOnly() {
      return host.readOnly;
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
