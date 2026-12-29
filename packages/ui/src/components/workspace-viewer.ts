import { html } from "lit";
import type { VellumWorkspaceElement } from "./vellum-workspace.js";

/** Bind both panes before connection, including the first render of a new split or session. */
export function renderWorkspaceViewer(
  host: VellumWorkspaceElement,
  pane: "primary" | "secondary",
  onLoad: (event: Event) => void,
  masks: Record<"primary" | "secondary", boolean> = { primary: false, secondary: false },
) {
  return html`
    <vellum-viewer
      data-pane=${pane}
      theme=${host.theme}
      locale=${host.locale}
      assets-path=${host.assetsPath}
      .respectPermissions=${host.respectPermissions}
      .readOnly=${host.readOnly}
      .currentUser=${host.currentUser}
      .restrictToOwnAuthor=${host.restrictToOwnAuthor}
      .maxDocumentBytes=${host.maxDocumentBytes}
      .memoryBudgetBytes=${host.memoryBudgetBytes}
      .allowedAdapters=${host.allowedAdapters}
      .allowedLinkDomains=${host.allowedLinkDomains}
      .allowedAssetOrigins=${host.allowedAssetOrigins}
      .trustedTypesPolicy=${host.trustedTypesPolicy}
      .trustedRootFingerprints=${host.trustedRootFingerprints}
      .hideAddressHeaders=${host.hideAddressHeaders}
      .genericDownloadNames=${host.genericDownloadNames}
      .genericPrintTitle=${host.genericPrintTitle}
      .hideTitle=${host.maskTitles}
      .disabledElements=${host.disabledElements}
      .disableForms=${host.disableForms}
      .disableTextSelection=${host.disableTextSelection}
      .disableContextMenu=${host.disableContextMenu}
      .keepSelectedTool=${host.keepSelectedTool}
      .maskAuthors=${masks[pane]}
      @mask-authors-change=${(event: CustomEvent<{ maskAuthors: boolean }>) => {
        masks[pane] = event.detail.maskAuthors;
      }}
      @document-load=${onLoad}
    ></vellum-viewer>
  `;
}
