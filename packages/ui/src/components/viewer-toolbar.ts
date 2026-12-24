import type { PdfSignatureReport, VellumUiMessages, ViewerState } from "@vellum/core";
import { html, type TemplateResult } from "lit";
import { renderSignatureBadge } from "./signature-status.js";
import "./tools-hub-panel.js";

export type ViewMode = "continuous" | "single" | "facing";

export interface ViewerToolbarProps {
  viewerState: ViewerState;
  messages: VellumUiMessages;
  sidebarOpen: boolean;
  searchOpen: boolean;
  viewMode: ViewMode;
  theme: "light" | "dark";
  signatureReport: PdfSignatureReport | null;
  signaturePanelOpen: boolean;
  onToggleSignaturePanel: () => void;
  onToggleSidebar: () => void;
  onToggleSearch: () => void;
  onOpenFileClick: () => void;
  onFileInputChange: (event: Event) => void;
  onMergePdfClick: () => void;
  onMergePdfFile: (event: Event) => void;
  onSavePdf: () => void;
  onFlattenPdf: () => void;
  onGoToPage: (pageNumber: number) => void;
  onZoomChange: (delta: number) => void;
  onFitWidth: () => void;
  onFitPage: () => void;
  onViewModeChange: (mode: ViewMode) => void;
  onRotate: () => void;
  onPrint: () => void;
  onToggleTheme: () => void;
}

export function renderViewerToolbar(props: ViewerToolbarProps): TemplateResult {
  const { viewerState, messages, sidebarOpen, theme } = props;
  const doc = viewerState?.document;
  const isPdf = doc?.mimeType === "application/pdf";
  const pageCount = doc?.pageCount ?? 0;

  return html`
    <div class="toolbar" part="toolbar" role="toolbar" aria-label="Document toolbar">
      <div class="toolbar-group">
        <button aria-pressed=${sidebarOpen ? "true" : "false"} @click=${props.onToggleSidebar}>
          ${sidebarOpen ? messages.hidePanel : messages.showPanel}
        </button>
        <button @click=${props.onOpenFileClick}>${messages.openFile}</button>
        <input
          id="file-picker"
          type="file"
          accept=".pdf,.hwp,.hwpx,.hml,.docx,.xlsx,.pptx,image/png,image/jpeg,image/webp,image/gif"
          @change=${props.onFileInputChange}
        />
        <button data-action="merge-pdf" ?disabled=${!isPdf} @click=${props.onMergePdfClick}>
          ${messages.mergePdf}
        </button>
        <input
          id="merge-picker"
          type="file"
          accept=".pdf,application/pdf"
          @change=${props.onMergePdfFile}
        />
        <button data-action="save-pdf" ?disabled=${!isPdf} @click=${props.onSavePdf}>
          ${messages.savePdf}
        </button>
        <button data-action="flatten-pdf" ?disabled=${!isPdf} @click=${props.onFlattenPdf}>
          ${messages.flattenPdf}
        </button>
        <span class="badge ${viewerState?.crossOriginIsolated ? "ok" : ""}">
          SAB: ${viewerState?.crossOriginIsolated ? "ON" : "OFF"}
        </span>
        ${renderSignatureBadge(
          props.signatureReport,
          props.signaturePanelOpen,
          messages,
          props.onToggleSignaturePanel,
        )}
      </div>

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
          .value=${String(viewerState?.currentPage ?? 1)}
          aria-label=${messages.page}
          ?disabled=${!doc}
          @change=${(e: Event) => props.onGoToPage(Number((e.target as HTMLInputElement).value))}
        />
        <span>/ ${pageCount}</span>
        <button
          ?disabled=${!doc || viewerState.currentPage >= pageCount}
          @click=${() => props.onGoToPage(viewerState.currentPage + 1)}
        >
          ${messages.next}
        </button>
      </div>

      <div class="toolbar-group">
        <button title="Zoom out" ?disabled=${!doc} @click=${() => props.onZoomChange(-0.25)}>-</button>
        <span>${Math.round((viewerState?.zoom ?? 1) * 100)}%</span>
        <button title="Zoom in" ?disabled=${!doc} @click=${() => props.onZoomChange(0.25)}>+</button>
        <button ?disabled=${!doc} @click=${props.onFitWidth}>${messages.fitWidth}</button>
        <button data-action="fit-page" ?disabled=${!doc} @click=${props.onFitPage}>
          ${messages.fitPage}
        </button>
        <select
          class="view-mode-select"
          data-action="view-mode"
          aria-label="View mode"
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
        </select>
        <button ?disabled=${!doc} @click=${props.onRotate}>${messages.rotate}</button>
        <button
          ?disabled=${!doc}
          aria-pressed=${props.searchOpen ? "true" : "false"}
          @click=${props.onToggleSearch}
        >
          ${messages.search}
        </button>
        <button ?disabled=${!doc} @click=${props.onPrint}>${messages.print}</button>
        <button @click=${props.onToggleTheme}>
          ${theme === "light" ? messages.dark : messages.light}
        </button>
        <vellum-tools-hub .messages=${messages}></vellum-tools-hub>
        <slot name="toolbar-end"></slot>
      </div>
    </div>
  `;
}
