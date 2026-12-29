import type {
  PdfAttachmentRow,
  PdfEncryptionOptions,
  PdfLayer,
  PdfSignatureReport,
  VellumUiMessages,
  ViewerState,
} from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { CustomHeaderItem } from "../controllers/ui-customization.js";
import type { ViewerTheme } from "../vellum-viewer.js";
import { icon } from "./icons.js";
import { renderPermissionBadge } from "./permission-status.js";
import { renderSignatureBadge } from "./signature-status.js";
import type { ViewerModuleOptions } from "./viewer-module.js";
import {
  type AnnotationMenu,
  type OverflowItem,
  renderViewerMoreMenu,
} from "./viewer-more-menu.js";
import "./tools-hub-panel.js";

export type ViewMode = "continuous" | "single" | "facing";

export const DEFAULT_FILE_ACCEPT =
  ".pdf,.hwp,.hwpx,.hml,.docx,.docm,.dotx,.dotm,.xlsx,.xlsm,.xltx,.xltm,.pptx,.pptm,.ppsx,.ppsm,.potx,.potm,.eml,.msg,.tif,.tiff,image/tiff,image/png,image/jpeg,image/webp,image/gif";

export function mergeFileAccept(extra?: string): string {
  const trimmed = extra?.trim() ?? "";
  if (!trimmed) return DEFAULT_FILE_ACCEPT;
  const seen = new Set(DEFAULT_FILE_ACCEPT.split(",").map((s) => s.trim().toLowerCase()));
  const out = DEFAULT_FILE_ACCEPT.split(",").map((s) => s.trim());
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (!token || seen.has(token.toLowerCase())) continue;
    seen.add(token.toLowerCase());
    out.push(token);
  }
  return out.join(",");
}

export interface ViewerToolsState {
  pdfLayers?: PdfLayer[];
  pdfLayerLimitExceeded?: boolean;
  pdfAttachments?: PdfAttachmentRow[];
  encryptStatus?: string;
  encryptError?: string;
}

export interface ViewerToolbarProps extends ViewerModuleOptions, ViewerToolsState {
  permissions?: import("@vellum/core").EffectiveUiPermissions;
  locale?: import("@vellum/core").VellumLocale;
  viewerState: ViewerState;
  messages: VellumUiMessages;
  sidebarOpen: boolean;
  searchOpen: boolean;
  theme: ViewerTheme;
  readOnly?: boolean;
  hideTitle?: boolean;
  /** Reading or annotating. Left out when the open document cannot be annotated. */
  mode?: { annotating: boolean; onChange: (annotating: boolean, barWidth: number) => void };
  annotationMenu?: AnnotationMenu;
  fileAccept?: string;
  disabledElements?: ReadonlySet<string> | ((id: string) => boolean);
  customHeaderItems?: CustomHeaderItem[];
  signatureReport: PdfSignatureReport | null;
  signaturePanelOpen: boolean;
  onLayerToggle?: (id: string, visible: boolean) => void;
  onLayerShowAll?: () => void;
  onLayerHideAll?: () => void;
  onEncryptSave?: (
    options: PdfEncryptionOptions,
    trigger: HTMLButtonElement,
    includeAnnotations?: boolean,
    generic?: boolean,
  ) => void;
  onToggleSignaturePanel: () => void;
  onToggleSidebar: () => void;
  onToggleSearch: () => void;
  onOpenFileClick: () => void;
  onFileInputChange: (event: Event) => void;
  onMergePdfClick: () => void;
  onMergePdfFile: (event: Event) => void;
  onSavePdf: (trigger: HTMLButtonElement) => void;
  onFlattenPdf: (trigger: HTMLButtonElement) => void;
  onPrint: (trigger: HTMLButtonElement) => void;
  onThemeChange: (theme: ViewerTheme) => void;
}

export function makeShowCheck(rule?: ReadonlySet<string> | ((id: string) => boolean)) {
  return (id: string) => (!rule ? true : typeof rule === "function" ? !rule(id) : !rule.has(id));
}

type Show = (id: string) => boolean;

function renderSidebarToggle({ sidebarOpen, messages, onToggleSidebar }: ViewerToolbarProps) {
  const label = sidebarOpen ? messages.hidePanel : messages.showPanel;
  return html`<button
    type="button"
    class="icon-btn"
    title=${label}
    aria-label=${label}
    aria-pressed=${sidebarOpen ? "true" : "false"}
    @click=${onToggleSidebar}
  >${icon("panel")}</button>`;
}

function renderLeftGroup(props: ViewerToolbarProps, show: Show) {
  const { viewerState, messages } = props;
  const doc = viewerState?.document;
  return html`
    <div class="toolbar-group toolbar-lead">
      ${show("sidebar") ? renderSidebarToggle(props) : nothing}
      ${doc?.title && !props.hideTitle ? html`<span class="doc-title" title=${doc.title}>${doc.title}</span>` : nothing}
      ${renderPermissionBadge(doc, props.permissions, props.locale)}
      ${renderSignatureBadge(
        props.signatureReport,
        props.signaturePanelOpen,
        messages,
        props.onToggleSignaturePanel,
      )}
    </div>
  `;
}

function renderModes({ mode, messages }: ViewerToolbarProps) {
  if (!mode) return nothing;
  const button = (annotating: boolean, name: string, label: string | undefined) => html`
    <button type="button" data-mode=${name} aria-pressed=${mode.annotating === annotating ? "true" : "false"}
      @click=${(event: Event) => {
        const bar = (event.currentTarget as HTMLElement).closest(".toolbar");
        if (mode.annotating !== annotating) mode.onChange(annotating, bar?.clientWidth ?? 0);
      }}>${label}</button>
  `;
  return html`
    <div class="segmented mode-switch" role="group" aria-label=${messages.modeLabel ?? nothing}>
      ${button(false, "view", messages.modeView)} ${button(true, "annotate", messages.modeAnnotate)}
    </div>
  `;
}

function renderSearchToggle(props: ViewerToolbarProps) {
  const expanded = props.searchOpen ? "true" : "false";
  return html`<button
    type="button"
    class="icon-btn"
    data-action="toggle-search"
    title=${props.messages.search}
    aria-label=${props.messages.search}
    ?disabled=${!props.viewerState?.document}
    aria-expanded=${expanded}
    aria-controls=${props.searchOpen ? "document-search" : nothing}
    aria-pressed=${expanded}
    @click=${props.onToggleSearch}
  >${icon("search")}</button>`;
}

function printDisabled({ viewerState, permissions }: ViewerToolbarProps): boolean {
  return !viewerState?.document?.pageCount || permissions?.canPrint === false;
}

function overflowItems(props: ViewerToolbarProps, show: Show, editDisabled: boolean) {
  const { messages, readOnly } = props;
  const items: OverflowItem[] = [];
  if (show("print")) {
    const disabled = printDisabled(props);
    items.push({
      action: "print",
      icon: "print",
      label: messages.print,
      disabled,
      run: props.onPrint,
    });
  }
  if (show("merge") && !readOnly) {
    items.push({
      action: "merge-pdf",
      icon: "merge",
      label: messages.mergePdf,
      disabled: editDisabled,
      run: props.onMergePdfClick,
    });
  }
  return items;
}

function renderPrintButton(props: ViewerToolbarProps) {
  const { messages } = props;
  return html`<button data-action="print" ?disabled=${printDisabled(props)}
    type="button"
    class="icon-btn"
    title=${messages.print}
    aria-label=${messages.print}
    @click=${(event: MouseEvent) => props.onPrint(event.currentTarget as HTMLButtonElement)}
  >${icon("print")}</button>`;
}

function renderFileActions(props: ViewerToolbarProps, show: Show, editDisabled: boolean) {
  const { messages, viewerState, readOnly } = props;
  const isPdf = viewerState?.document?.mimeType === "application/pdf";
  return html`
    ${
      show("openFile") && !viewerState?.document
        ? html`<button type="button" class="text-btn" @click=${props.onOpenFileClick}>${messages.openFile}</button>`
        : nothing
    }
    <input
      id="file-picker"
      type="file"
      accept=${mergeFileAccept(props.fileAccept)}
      @change=${props.onFileInputChange}
    />
    ${
      show("merge") && !readOnly
        ? html`<button type="button" class="text-btn" data-action="merge-pdf" ?disabled=${editDisabled} @click=${props.onMergePdfClick}>
            ${messages.mergePdf}
          </button>`
        : nothing
    }
    <input
      id="merge-picker"
      type="file"
      ?disabled=${editDisabled || readOnly}
      accept=".pdf,application/pdf"
      @change=${props.onMergePdfFile}
    />
    ${
      show("save")
        ? html`<button type="button" class="text-btn primary-btn" data-action="save-pdf" ?disabled=${!isPdf} @click=${(event: MouseEvent) => props.onSavePdf(event.currentTarget as HTMLButtonElement)}>
            ${messages.savePdf}
          </button>`
        : nothing
    }
  `;
}

function renderToolsHub(props: ViewerToolbarProps) {
  const { viewerState } = props;
  return html`<vellum-tools-hub
    .trustedTypesPolicy=${props.trustedTypesPolicy}
    .onModuleError=${props.onModuleError}
    .messages=${props.messages}
    .layers=${props.pdfLayers ?? []}
    .layerLimitExceeded=${props.pdfLayerLimitExceeded ?? false}
    .layersReadOnly=${props.readOnly || props.permissions?.canModify === false}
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

function renderRightGroup(props: ViewerToolbarProps, show: Show) {
  const { viewerState, messages } = props;
  const isPdf = viewerState?.document?.mimeType === "application/pdf";
  const editDisabled = !isPdf || props.permissions?.canModify === false;
  return html`
    <div class="toolbar-group toolbar-end">
      ${show("search") ? renderSearchToggle(props) : nothing}
      ${show("print") ? renderPrintButton(props) : nothing}
      ${renderFileActions(props, show, editDisabled)}
      ${show("tools") ? renderToolsHub(props) : nothing}
      ${(props.customHeaderItems ?? []).map(
        (item) => html`
          <button
            class="custom-header-btn"
            data-custom-item=${item.id}
            title=${item.title ?? item.label}
            @click=${item.onClick}
          >
            ${item.label}
          </button>
        `,
      )}
      ${renderViewerMoreMenu({
        messages,
        show,
        theme: props.theme,
        readOnly: props.readOnly,
        flattenDisabled: editDisabled,
        annotations: props.annotationMenu,
        overflow: overflowItems(props, show, editDisabled),
        crossOriginIsolated: Boolean(viewerState?.crossOriginIsolated),
        onOpenFileClick: props.onOpenFileClick,
        onFlattenPdf: props.onFlattenPdf,
        onThemeChange: props.onThemeChange,
      })}
      <slot name="toolbar-end"></slot>
    </div>
  `;
}

export function renderViewerToolbar(props: ViewerToolbarProps): TemplateResult {
  const show = makeShowCheck(props.disabledElements);
  return html`
    <div class="toolbar" part="toolbar" role="toolbar" aria-label=${props.messages.documentToolbar}>
      ${renderLeftGroup(props, show)} ${renderModes(props)} ${renderRightGroup(props, show)}
    </div>
  `;
}
