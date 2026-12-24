import type { ViewerState } from "@vellum/core";
import { html, type TemplateResult } from "lit";

export interface ViewerToolbarProps {
  viewerState: ViewerState;
  sidebarOpen: boolean;
  theme: "light" | "dark";
  onToggleSidebar: () => void;
  onOpenFileClick: () => void;
  onFileInputChange: (event: Event) => void;
  onGoToPage: (pageNumber: number) => void;
  onZoomChange: (delta: number) => void;
  onFitWidth: () => void;
  onRotate: () => void;
  onPrint: () => void;
  onToggleTheme: () => void;
}

export function renderViewerToolbar(props: ViewerToolbarProps): TemplateResult {
  const { viewerState, sidebarOpen, theme } = props;
  const doc = viewerState?.document;
  const pageCount = doc?.pageCount ?? 0;

  return html`
    <div class="toolbar" part="toolbar">
      <div class="toolbar-group">
        <button @click=${props.onToggleSidebar}>
          ${sidebarOpen ? "Hide Panel" : "Show Panel"}
        </button>
        <button @click=${props.onOpenFileClick}>Open File</button>
        <input
          id="file-picker"
          type="file"
          accept=".pdf,image/png,image/jpeg,image/webp,image/gif"
          @change=${props.onFileInputChange}
        />
        <span class="badge ${viewerState?.crossOriginIsolated ? "ok" : ""}">
          SAB: ${viewerState?.crossOriginIsolated ? "ON" : "OFF"}
        </span>
      </div>

      <div class="toolbar-group">
        <button
          ?disabled=${!doc || viewerState.currentPage <= 1}
          @click=${() => props.onGoToPage(viewerState.currentPage - 1)}
        >
          Prev
        </button>
        <input
          class="page-input"
          type="number"
          min="1"
          max=${pageCount || 1}
          .value=${String(viewerState?.currentPage ?? 1)}
          ?disabled=${!doc}
          @change=${(e: Event) => props.onGoToPage(Number((e.target as HTMLInputElement).value))}
        />
        <span>/ ${pageCount}</span>
        <button
          ?disabled=${!doc || viewerState.currentPage >= pageCount}
          @click=${() => props.onGoToPage(viewerState.currentPage + 1)}
        >
          Next
        </button>
      </div>

      <div class="toolbar-group">
        <button ?disabled=${!doc} @click=${() => props.onZoomChange(-0.25)}>-</button>
        <span>${Math.round((viewerState?.zoom ?? 1) * 100)}%</span>
        <button ?disabled=${!doc} @click=${() => props.onZoomChange(0.25)}>+</button>
        <button ?disabled=${!doc} @click=${props.onFitWidth}>Fit Width</button>
        <button ?disabled=${!doc} @click=${props.onRotate}>Rotate</button>
        <button ?disabled=${!doc} @click=${props.onPrint}>Print</button>
        <button @click=${props.onToggleTheme}>${theme === "light" ? "Dark" : "Light"}</button>
        <slot name="toolbar-end"></slot>
      </div>
    </div>
  `;
}
