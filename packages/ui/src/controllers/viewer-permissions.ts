import {
  type PdfPermissionAccessLevel,
  resolveEffectiveUiPermissions,
  resolvePermissionAccessLevel,
  type ViewerState,
} from "@vellum-sdk/core";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { AnnotationController } from "./annotation-controller.js";
import { applySaasViewerHostStyles } from "./viewer-saas-options.js";

export { resolvePermissionAccessLevel };

export interface PermissionHost {
  respectPermissions?: boolean;
  viewerState?: ViewerState;
}

export function viewerPermissionAccessLevel(host: PermissionHost): PdfPermissionAccessLevel | null {
  return resolvePermissionAccessLevel(host.viewerState?.document);
}

export function viewerPermissions(host: PermissionHost) {
  const permissions = resolveEffectiveUiPermissions(
    host.viewerState?.document,
    host.respectPermissions,
  );
  // The old document remains loaded during replacement. Check the live state even for
  // events delivered before Lit has updated the controls.
  return host.viewerState?.loading
    ? { ...permissions, canModify: false, canAnnotate: false }
    : permissions;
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
  // A PDF has its comments beside the page, not in this tab of the side panel.
  if (host.sidebarTab === "comments" && host.viewerState?.document?.mimeType === "application/pdf")
    host.sidebarTab = "thumbnails";
  if (host.viewerState?.loading) {
    // Do not complete an interrupted gesture. Preserve the tool if the old document returns.
    annotations.draft = null;
    host.signatureModalOpen = false;
  } else if (
    !permissions.canAnnotate ||
    host.disabledElements?.includes("annotations") ||
    (!permissions.canModify && annotations.tool === "redact")
  ) {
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
  permissions?: import("@vellum-sdk/core").EffectiveUiPermissions;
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
