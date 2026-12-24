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

const VIEWPORT_VIRTUALIZE_THRESHOLD = 60;
const VIEWPORT_WINDOW_RADIUS = 25;
const VIEWPORT_PAGE_GAP_PX = 16;

function getPageHeightPx(page: PageInfo, viewerState: ViewerState): number {
  const swapped = viewerState.rotation === 90 || viewerState.rotation === 270;
  return Math.round((swapped ? page.width : page.height) * viewerState.zoom);
}

function getPageBoxStyle(page: PageInfo, viewerState: ViewerState): string {
  const swapped = viewerState.rotation === 90 || viewerState.rotation === 270;
  const w = Math.round((swapped ? page.height : page.width) * viewerState.zoom);
  const h = Math.round((swapped ? page.width : page.height) * viewerState.zoom);
  return `width:${w}px;height:${h}px;`;
}

interface ViewportWindow {
  startIdx: number;
  endIdx: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
}

function computeViewportWindow(
  pages: PageInfo[],
  state: ViewerState,
  viewMode: ViewMode,
): ViewportWindow {
  const totalPages = pages.length;
  if (viewMode === "single") {
    const startIdx = Math.max(0, Math.min(totalPages - 1, state.currentPage - 1));
    return {
      startIdx,
      endIdx: Math.min(totalPages, startIdx + 1),
      topSpacerPx: 0,
      bottomSpacerPx: 0,
    };
  }
  if (totalPages <= VIEWPORT_VIRTUALIZE_THRESHOLD) {
    return { startIdx: 0, endIdx: totalPages, topSpacerPx: 0, bottomSpacerPx: 0 };
  }
  const center = Math.max(0, Math.min(totalPages - 1, state.currentPage - 1));
  const startIdx = Math.max(0, center - VIEWPORT_WINDOW_RADIUS);
  const endIdx = Math.min(totalPages, center + VIEWPORT_WINDOW_RADIUS + 1);
  let topSpacerPx = 0;
  let bottomSpacerPx = 0;
  for (let i = 0; i < startIdx; i++) {
    const p = pages[i];
    if (p) topSpacerPx += getPageHeightPx(p, state) + VIEWPORT_PAGE_GAP_PX;
  }
  for (let i = endIdx; i < totalPages; i++) {
    const p = pages[i];
    if (p) bottomSpacerPx += getPageHeightPx(p, state) + VIEWPORT_PAGE_GAP_PX;
  }
  return { startIdx, endIdx, topSpacerPx, bottomSpacerPx };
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
    const { startIdx, endIdx, topSpacerPx, bottomSpacerPx } = computeViewportWindow(
      doc.pages,
      st,
      viewMode,
    );
    const slots = doc.pages.slice(startIdx, endIdx).map(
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
    if (topSpacerPx === 0 && bottomSpacerPx === 0) {
      return slots;
    }
    return html`
      ${topSpacerPx > 0 ? html`<div class="page-spacer" style="height:${topSpacerPx}px;"></div>` : ""}
      ${slots}
      ${bottomSpacerPx > 0 ? html`<div class="page-spacer" style="height:${bottomSpacerPx}px;"></div>` : ""}
    `;
  }
  return html`
    <div class="empty-state">
      <strong>Vellum WebViewer</strong><br />
      ${emptyHint}
    </div>
  `;
}
