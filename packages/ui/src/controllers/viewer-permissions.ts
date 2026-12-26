import { resolveEffectiveUiPermissions, type ViewerState } from "@vellum/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { AnnotationController } from "./annotation-controller.js";
import { applySaasViewerHostStyles } from "./viewer-saas-options.js";

export interface PermissionHost {
  respectPermissions?: boolean;
  viewerState?: ViewerState;
}

export function viewerPermissions(host: PermissionHost) {
  return resolveEffectiveUiPermissions(host.viewerState?.document, host.respectPermissions);
}

/** Permission flags are advisory. Keep them separate from the host's own read-only policy. */
export function viewerAccess(host: VellumViewerElement) {
  const permissions = viewerPermissions(host);
  return {
    permissions,
    supportsRedaction: host.getEngine()?.supportsRedaction() ?? false,
    disableTextSelection: host.disableTextSelection || !permissions.canCopy,
    readOnly: host.readOnly,
    disableForms: host.disableForms || !permissions.canModify,
  };
}

export function updateViewerAccess(host: VellumViewerElement, annotations: AnnotationController) {
  const { permissions, disableForms, disableTextSelection } = viewerAccess(host);
  if (!permissions.canAnnotate || (!permissions.canModify && annotations.tool === "redact")) {
    annotations.setTool("select");
  }
  applySaasViewerHostStyles(host, {
    disableForms,
    disableTextSelection,
    redactionFillColor: host.redactionFillColor,
    redactionOutlineColor: host.redactionOutlineColor,
  });
}

export function shellAccess(props: {
  readOnly?: boolean;
  supportsRedaction?: boolean;
  permissions?: import("@vellum/core").EffectiveUiPermissions;
  annotations: AnnotationController;
  viewerState?: ViewerState;
}) {
  const readOnly = props.readOnly ?? Boolean(props.annotations.permissions?.readOnly);
  const annotating = !readOnly && props.permissions?.canAnnotate !== false;
  return {
    readOnly,
    annotationsSupported: props.viewerState?.document?.mimeType === "application/pdf" && annotating,
    redactDisabled:
      !props.supportsRedaction || !annotating || props.permissions?.canModify === false,
  };
}
