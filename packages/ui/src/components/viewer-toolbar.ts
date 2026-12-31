import type {
  PdfAttachmentRow,
  PdfEncryptionOptions,
  PdfLayer,
  PdfSignatureReport,
  VellumUiMessages,
  ViewerState,
} from "@vellum-sdk/core";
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
  type ToolItem,
} from "./viewer-more-menu.js";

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
  /** Items of the page bar for the More menu of a phone. */
  pageView?: OverflowItem[];
  permissions?: import("@vellum-sdk/core").EffectiveUiPermissions;
  locale?: import("@vellum-sdk/core").VellumLocale;
  viewerState: ViewerState;
  messages: VellumUiMessages;
  sidebarOpen: boolean;
  searchOpen: boolean;
  theme: ViewerTheme;
  readOnly?: boolean;
  hideTitle?: boolean;
  /** Reading or annotating. Left out when the open document cannot be annotated. */
  /** Optional document horizontal ruler toggle shown for DOCX/HWP documents. */
  ruler?: { visible: boolean; label: string; onToggle: (target: EventTarget | null) => void };
  mode?: {
    annotating: boolean;
    activeLabel?: string;
    onChange: (annotating: boolean, barWidth: number) => void;
  };
  annotationMenu?: AnnotationMenu;
  tools?: ToolItem[];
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
    class="icon-btn sidebar-toggle"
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
      ${button(false, "view", messages.modeView)} ${button(true, "annotate", mode.activeLabel ?? messages.modeAnnotate)}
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
  const doc = props.viewerState?.document;
  if (show("merge") && !readOnly && (!doc || doc.mimeType === "application/pdf")) {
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
  // Merging and saving are for PDFs, so another open document does not show them.
  const offered = isPdf || !viewerState?.document;
  return html`
    ${renderFilePicker(props)}
    ${
      show("merge") && !readOnly && offered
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
      show("save") && offered
        ? html`<button type="button" class="text-btn primary-btn" data-action="save-pdf" ?disabled=${!isPdf} @click=${(event: MouseEvent) => props.onSavePdf(event.currentTarget as HTMLButtonElement)}>
            ${messages.savePdf}
          </button>`
        : nothing
    }
  `;
}

function renderRightGroup(props: ViewerToolbarProps, show: Show) {
  const { viewerState, messages } = props;
  const isPdf = viewerState?.document?.mimeType === "application/pdf";
  const editDisabled = !isPdf || props.permissions?.canModify === false;
  return html`
    <div class="toolbar-group toolbar-end">
      ${
        props.ruler
          ? html`<button
              type="button"
              class="text-btn ruler-toggle-btn"
              data-action="toggle-ruler"
              aria-pressed=${props.ruler.visible ? "true" : "false"}
              @click=${(e: MouseEvent) => props.ruler?.onToggle(e.currentTarget)}
            >${props.ruler.label}</button>`
          : nothing
      }
      ${show("search") ? renderSearchToggle(props) : nothing}
      ${show("print") ? renderPrintButton(props) : nothing}
      ${renderFileActions(props, show, editDisabled)}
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
        tools: show("tools") ? props.tools : undefined,
        pageView: props.pageView,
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

/** The empty screen opens this too, so it stays when the bars are hidden. */
export function renderFilePicker(
  props: Pick<ViewerToolbarProps, "fileAccept" | "onFileInputChange">,
) {
  return html`<input
    id="file-picker"
    type="file"
    accept=${mergeFileAccept(props.fileAccept)}
    @change=${props.onFileInputChange}
  />`;
}
