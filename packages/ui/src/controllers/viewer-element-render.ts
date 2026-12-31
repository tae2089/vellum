import type { VellumLocale, ViewerState } from "@vellum-sdk/core";
import type { LinkLayerOptions } from "../components/link-layer.js";
import { renderViewerShell } from "../components/viewer-shell.js";
import type { VellumViewerElement } from "../vellum-viewer.js";
import type { createViewerAliasBinding } from "./author-alias.js";
import type { EncryptNotice, ViewerShellActions } from "./viewer-actions.js";
import { rememberShellProps, saveFailureNotice } from "./viewer-commands.js";
import type { ViewerConfirmations } from "./viewer-confirmations.js";
import {
  buildHostShellProps,
  buildViewerSnapshotFromElement,
  type ViewerRenderSnapshot,
} from "./viewer-host-actions.js";
import { viewerAccess } from "./viewer-permissions.js";
import { getViewerRecoveryBannerProps } from "./viewer-recovery.js";

/** Assembles and renders `<vellum-viewer>` shell props to keep `vellum-viewer.ts` concise. */
export function renderViewerElement(
  host: VellumViewerElement & {
    locale: VellumLocale;
    encryptNotice: EncryptNotice;
    viewerState: ViewerState;
  },
  deps: Pick<
    ViewerRenderSnapshot,
    "renderer" | "search" | "annotations" | "engine" | "uiCustomization" | "requestUpdate"
  > & {
    shellActions: ViewerShellActions;
    confirmations: ViewerConfirmations;
    authorAliases: ReturnType<typeof createViewerAliasBinding>;
    linkOptions: LinkLayerOptions;
  },
) {
  const props = buildHostShellProps(
    buildViewerSnapshotFromElement(host, {
      renderer: deps.renderer,
      search: deps.search,
      annotations: deps.annotations,
      engine: deps.engine,
      uiCustomization: deps.uiCustomization,
      requestUpdate: deps.requestUpdate,
    }),
    deps.shellActions,
  );
  const shell = rememberShellProps(host, {
    ...props,
    hideBars: host.hideBars,
    ...deps.authorAliases.props(props.messages),
    renderInterruption: deps.renderer.interruption.notice(host.viewerState?.document),
    ...deps.confirmations.actions(props),
    linkOptions: deps.linkOptions,
    ...viewerAccess(host),
    ...getViewerRecoveryBannerProps(host),
    saveFailure: saveFailureNotice(host),
  });
  return renderViewerShell(shell);
}
