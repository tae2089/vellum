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
import { renderPermissionBadge } from "./permission-status.js";
import { renderSignatureBadge } from "./signature-status.js";
import type { ViewerModuleOptions } from "./viewer-module.js";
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
  viewMode: ViewMode;
  theme: "light" | "dark" | "high-contrast";
  readOnly?: boolean;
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
  onGoToPage: (pageNumber: number) => void;
  onZoomChange: (delta: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onRotate: () => void;
  onPrint: (trigger: HTMLButtonElement) => void;
  onToggleTheme: () => void;
}

function makeShowCheck(rule?: ReadonlySet<string> | ((id: string) => boolean)) {
  return (id: string) => (!rule ? true : typeof rule === "function" ? !rule(id) : !rule.has(id));
}

function renderLeftGroup(props: ViewerToolbarProps, show: (id: string) => boolean) {
  const { viewerState, messages, sidebarOpen } = props;
  const isPdf = viewerState?.document?.mimeType === "application/pdf";
  const editDisabled = !isPdf || props.permissions?.canModify === false;
  return html`
    <div class="toolbar-group">
      ${
        show("sidebar")
          ? html`<button aria-pressed=${sidebarOpen ? "true" : "false"} @click=${props.onToggleSidebar}>
              ${sidebarOpen ? messages.hidePanel : messages.showPanel}
            </button>`
          : nothing
      }
      ${show("openFile") ? html`<button @click=${props.onOpenFileClick}>${messages.openFile}</button>` : nothing}
      <input
        id="file-picker"
        type="file"
        accept=${mergeFileAccept(props.fileAccept)}
        @change=${props.onFileInputChange}
      />
      ${
        show("merge") && !props.readOnly
          ? html`<button data-action="merge-pdf" ?disabled=${editDisabled} @click=${props.onMergePdfClick}>
              ${messages.mergePdf}
            </button>`
          : nothing
      }
      <input
        id="merge-picker"
        type="file"
        ?disabled=${editDisabled || props.readOnly}
        accept=".pdf,application/pdf"
        @change=${props.onMergePdfFile}
      />
      ${
        show("save")
          ? html`<button data-action="save-pdf" ?disabled=${!isPdf} @click=${(event: MouseEvent) => props.onSavePdf(event.currentTarget as HTMLButtonElement)}>
              ${messages.savePdf}
            </button>`
          : nothing
      }
      ${
        show("flatten") && !props.readOnly
          ? html`<button data-action="flatten-pdf" ?disabled=${editDisabled} @click=${(event: MouseEvent) => props.onFlattenPdf(event.currentTarget as HTMLButtonElement)}>
              ${messages.flattenPdf}
            </button>`
          : nothing
      }
      <span class="badge ${viewerState?.crossOriginIsolated ? "ok" : ""}">
        SAB: ${viewerState?.crossOriginIsolated ? "ON" : "OFF"}
      </span>
      ${renderPermissionBadge(viewerState?.document, props.permissions, props.locale)}
      ${renderSignatureBadge(
        props.signatureReport,
        props.signaturePanelOpen,
        messages,
        props.onToggleSignaturePanel,
      )}
    </div>
  `;
}

function renderSearchToggle(props: ViewerToolbarProps) {
  const expanded = props.searchOpen ? "true" : "false";
  return html`<button
    data-action="toggle-search"
    ?disabled=${!props.viewerState?.document}
    aria-expanded=${expanded}
    aria-controls=${props.searchOpen ? "document-search" : nothing}
    aria-pressed=${expanded}
    @click=${props.onToggleSearch}
  >
    ${props.messages.search}
  </button>`;
}

function zoomControls(props: ViewerToolbarProps) {
  const { viewerState, messages } = props;
  const doc = viewerState?.document;
  const zoom = viewerState?.zoom ?? 1;
  return html`      <button title=${messages.zoomOut} aria-label=${messages.zoomOut} ?disabled=${!doc || zoom <= 0.25} @click=${() => props.onZoomChange(-0.25)}>-</button>
      <span>${Math.round(zoom * 100)}%</span>
      <button title=${messages.zoomIn} aria-label=${messages.zoomIn} ?disabled=${!doc || zoom >= 4} @click=${() => props.onZoomChange(0.25)}>+</button>
`;
}
function renderRightGroup(props: ViewerToolbarProps, show: (id: string) => boolean) {
  const { viewerState, messages, theme } = props;
  const doc = viewerState?.document;
  return html`
    <div class="toolbar-group">
      ${zoomControls(props)}
      <button ?disabled=${!doc} @click=${props.onFitWidth}>${messages.fitWidth}</button>
      <button data-action="fit-page" ?disabled=${!doc} @click=${props.onFitPage}>
        ${messages.fitPage}
      </button>
      ${
        show("viewMode")
          ? html`<select
              class="view-mode-select"
              data-action="view-mode"
              aria-label=${messages.viewModeLabel}
              .value=${props.viewMode}
              ?disabled=${!doc}
              @change=${(e: Event) =>
                props.onViewModeChange((e.target as HTMLSelectElement).value as ViewMode)}
            >
              <option value="continuous" ?selected=${props.viewMode === "continuous"}>
                ${messages.viewContinuous}
              </option>
              <option value="single" ?selected=${props.viewMode === "single"}>
                ${messages.viewSingle}
              </option>
              <option value="facing" ?selected=${props.viewMode === "facing"}>
                ${messages.viewFacing}
              </option>
            </select>`
          : nothing
      }
      ${show("rotate") ? html`<button ?disabled=${!doc} @click=${props.onRotate}>${messages.rotate}</button>` : nothing}
      ${show("search") ? renderSearchToggle(props) : nothing}
      ${show("print") ? html`<button data-action="print" ?disabled=${!doc || doc.pageCount === 0 || props.permissions?.canPrint === false} @click=${(event: MouseEvent) => props.onPrint(event.currentTarget as HTMLButtonElement)}>${messages.print}</button>` : nothing}
      ${
        show("theme")
          ? html`<button @click=${props.onToggleTheme}>
              ${theme === "light" ? messages.dark : messages.light}
            </button>`
          : nothing
      }
      ${
        show("tools")
          ? html`<vellum-tools-hub
              .trustedTypesPolicy=${props.trustedTypesPolicy}
              .onModuleError=${props.onModuleError}
              .messages=${messages}
              .layers=${props.pdfLayers ?? []}
              .layerLimitExceeded=${props.pdfLayerLimitExceeded ?? false}
              .layersReadOnly=${props.readOnly || props.permissions?.canModify === false}
              .attachments=${props.pdfAttachments ?? []}
              .encryptionAvailable=${doc?.mimeType === "application/pdf" && !viewerState?.loading}
              .encryptStatus=${props.encryptStatus ?? ""}
              .encryptError=${props.encryptError ?? ""}
              @layer-toggle=${(e: CustomEvent<{ id: string; visible: boolean }>) =>
                props.onLayerToggle?.(e.detail.id, e.detail.visible)}
              @layer-show-all=${() => props.onLayerShowAll?.()}
              @layer-hide-all=${() => props.onLayerHideAll?.()}
              .onEncryptionRequest=${(e: CustomEvent<PdfEncryptionOptions>) => {
                const source = e.currentTarget as HTMLElement;
                const trigger =
                  source.shadowRoot?.querySelector<HTMLButtonElement>('button[type="submit"]');
                if (trigger) props.onEncryptSave?.(e.detail, trigger);
              }}
            ></vellum-tools-hub>`
          : nothing
      }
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
      <slot name="toolbar-end"></slot>
    </div>
  `;
}

export function renderViewerToolbar(props: ViewerToolbarProps): TemplateResult {
  const { viewerState, messages } = props;
  const doc = viewerState?.document;
  const pageCount = doc?.pageCount ?? 0;
  const show = makeShowCheck(props.disabledElements);
  const currentPage = viewerState?.currentPage ?? 1;
  const commitPageNumber = (event: Event) => {
    const input = event.currentTarget as HTMLInputElement;
    const requestedPage = input.valueAsNumber;
    // Lit skips the value binding when an invalid or clamped value leaves the page unchanged.
    input.value = String(currentPage);
    if (Number.isInteger(requestedPage) && requestedPage !== currentPage) {
      props.onGoToPage(requestedPage);
    }
  };

  return html`
    <div class="toolbar" part="toolbar" role="toolbar" aria-label=${messages.documentToolbar}>
      ${renderLeftGroup(props, show)}
      <div class="toolbar-group">
        <button
          ?disabled=${!doc || viewerState.currentPage <= 1}
          @click=${() => props.onGoToPage(viewerState.currentPage - 1)}
        >
          ${messages.prev}
        </button>
        <input
          class="page-input"
          type="number"
          min="1"
          max=${pageCount || 1}
          .value=${String(currentPage)}
          aria-label=${messages.page}
          ?disabled=${!doc}
          @change=${commitPageNumber}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
            e.preventDefault();
            commitPageNumber(e);
          }}
        />
        <span>/ ${pageCount}</span>
        <button
          ?disabled=${!doc || viewerState.currentPage >= pageCount}
          @click=${() => props.onGoToPage(viewerState.currentPage + 1)}
        >
          ${messages.next}
        </button>
      </div>
      ${renderRightGroup(props, show)}
    </div>
  `;
}
