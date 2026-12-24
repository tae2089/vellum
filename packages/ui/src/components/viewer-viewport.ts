import type {
  AnnotationPoint,
  FormField,
  PageInfo,
  PageLink,
  PageTextContent,
  ViewerState,
} from "@vellum/core";
import { html, type TemplateResult } from "lit";
import type { AnnotationController } from "../controllers/annotation-controller.js";
import type { SearchController } from "../controllers/search-controller.js";
import { renderAnnotationLayer } from "./annotation-layer.js";
import { type FormFieldChangeHandler, renderFormLayer } from "./form-layer.js";
import { renderLinkLayer } from "./link-layer.js";
import { renderSearchHighlightLayer } from "./search-highlight-layer.js";
import { renderTextLayer } from "./text-layer.js";
import type { ViewMode } from "./viewer-toolbar.js";

export interface ViewportAnnotationHandlers {
  onSelectAnnotation: (id: string | null) => void;
  onPointerStart: (pageIndex: number, point: AnnotationPoint) => void;
  onPointerMove: (point: AnnotationPoint) => void;
  onPointerEnd: () => void;
}

export interface ViewerViewportProps {
  viewerState: ViewerState;
  loadingLabel: string;
  emptyHint: string;
  pageTexts: Map<number, PageTextContent>;
  pageFormFields: Map<number, FormField[]>;
  pageLinks: Map<number, PageLink[]>;
  viewMode: ViewMode;
  onGoToPage: (pageNumber: number) => void;
  onFormFieldChange: FormFieldChangeHandler;
  search: SearchController;
  annotations: AnnotationController;
  annotationHandlers: ViewportAnnotationHandlers;
}

function getPageBoxStyle(page: PageInfo, viewerState: ViewerState): string {
  const swapped = viewerState.rotation === 90 || viewerState.rotation === 270;
  const w = Math.round((swapped ? page.height : page.width) * viewerState.zoom);
  const h = Math.round((swapped ? page.width : page.height) * viewerState.zoom);
  return `width:${w}px;height:${h}px;`;
}

export function renderViewerViewport(
  props: ViewerViewportProps,
): TemplateResult | TemplateResult[] {
  const {
    viewerState: st,
    loadingLabel,
    emptyHint,
    pageTexts,
    pageFormFields,
    pageLinks,
    viewMode,
    onGoToPage,
    onFormFieldChange,
    search,
    annotations,
  } = props;
  const doc = st?.document;

  if (st?.loading) {
    return html`<div class="empty-state">${loadingLabel}</div>`;
  }
  if (st?.error) {
    return html`<div class="error-banner"><strong>Error:</strong> ${st.error}</div>`;
  }
  if (doc) {
    const visiblePages =
      viewMode === "single"
        ? doc.pages.slice(Math.max(0, st.currentPage - 1), Math.max(1, st.currentPage))
        : doc.pages;
    return visiblePages.map(
      (page) => html`
        <div class="page-slot" data-page=${page.pageIndex} style=${getPageBoxStyle(page, st)}>
          <canvas width="0" height="0"></canvas>
          ${renderSearchHighlightLayer(
            search.getMatchesForPage(page.pageIndex),
            search.activeIndex,
            st.rotation,
          )}
          ${renderTextLayer(pageTexts.get(page.pageIndex), st.zoom, st.rotation)}
          ${renderLinkLayer(pageLinks.get(page.pageIndex), st.rotation, onGoToPage)}
          ${renderFormLayer(pageFormFields.get(page.pageIndex), st.rotation, onFormFieldChange)}
          ${renderAnnotationLayer({
            pageIndex: page.pageIndex,
            annotations: annotations.getForPage(page.pageIndex),
            selectedId: annotations.selectedId,
            tool: annotations.tool,
            rotation: st.rotation,
            draft: annotations.draft,
            ...props.annotationHandlers,
          })}
        </div>
      `,
    );
  }
  return html`
    <div class="empty-state">
      <strong>Vellum WebViewer</strong><br />
      ${emptyHint}
    </div>
  `;
}
