import type { PdfEncryptionOptions } from "@vellum-sdk/core";
import { html, nothing } from "lit";
import { isHwpMimeType } from "../controllers/viewer-hwp-editor.js";
import { shellAccess } from "../controllers/viewer-permissions.js";
import type { MailAttachments } from "./attachment-panel.js";
import {
  DEFAULT_ENABLED_TOOLS,
  resolveToolsHubLabel,
  type ToolsHubTab,
  type VellumToolsHubElement,
} from "./tools-hub-panel.js";
import type { ViewerShellProps } from "./viewer-shell.js";

/** Only one panel is beside the page at a time: a later one replaces the one that is open. */
export function toolsHubIn(node: Node): VellumToolsHubElement | null {
  return (node.getRootNode() as ShadowRoot).querySelector<VellumToolsHubElement>(
    "vellum-tools-hub",
  );
}

export interface ToolItem {
  tab: ToolsHubTab;
  label: string;
  count?: number;
  open: (opener: HTMLButtonElement) => void;
}

/** The document tools of the More menu. Layers and security are parts of a PDF. */
export function documentTools(props: ViewerShellProps): ToolItem[] {
  const document = props.viewerState?.document;
  if (!document) return [];
  const isPdf = document.mimeType === "application/pdf";
  const isHwp = isHwpMimeType(document.mimeType);
  const { readOnly } = shellAccess(props);
  // Undefined for anything but a mail message.
  const mail = (document as { mailAttachments?: MailAttachments }).mailAttachments?.count;
  const count = isPdf ? props.pdfAttachments?.length : mail;
  const items: ToolItem[] = DEFAULT_ENABLED_TOOLS.filter((tab) => {
    if (tab === "layers" || tab === "security") return isPdf;
    return tab !== "attachments" || isPdf || mail !== undefined;
  }).map((tab) => ({
    tab,
    label: resolveToolsHubLabel(tab, props.messages),
    count: tab === "attachments" ? count : undefined,
    open: (opener) => {
      props.onCloseSignaturePanel();
      toolsHubIn(opener)?.openTool(tab);
    },
  }));
  if (isHwp && !readOnly) {
    items.unshift({
      tab: "hwp-edit",
      label: resolveToolsHubLabel("hwp-edit", props.messages),
      open: (opener) => {
        props.onCloseSignaturePanel();
        toolsHubIn(opener)?.openTool("hwp-edit");
      },
    });
  }
  return items;
}

export function renderToolsPanel(props: ViewerShellProps) {
  if (props.disabledElements?.includes("tools")) return nothing;
  const { viewerState } = props;
  const { readOnly } = shellAccess(props);
  return html`<vellum-tools-hub
    class="side-panel"
    docked
    .trustedTypesPolicy=${props.trustedTypesPolicy}
    .onModuleError=${props.onModuleError}
    .locale=${props.locale ?? "en"}
    .messages=${props.messages}
    .layers=${props.pdfLayers ?? []}
    .layerLimitExceeded=${props.pdfLayerLimitExceeded ?? false}
    .layersReadOnly=${readOnly || props.permissions?.canModify === false}
    .attachments=${props.pdfAttachments ?? []}
    .encryptionAvailable=${viewerState?.document?.mimeType === "application/pdf" && !viewerState?.loading}
    .encryptStatus=${props.encryptStatus ?? ""}
    .encryptError=${props.encryptError ?? ""}
    @layer-toggle=${(e: CustomEvent<{ id: string; visible: boolean }>) =>
      props.onLayerToggle?.(e.detail.id, e.detail.visible)}
    @layer-show-all=${() => props.onLayerShowAll?.()}
    @layer-hide-all=${() => props.onLayerHideAll?.()}
    .onEncryptionRequest=${(e: CustomEvent<PdfEncryptionOptions>) => {
      const source = e.currentTarget as HTMLElement;
      const trigger = source.shadowRoot?.querySelector<HTMLButtonElement>('button[type="submit"]');
      if (trigger) props.onEncryptSave?.(e.detail, trigger);
    }}
  ></vellum-tools-hub>`;
}
