import type {
  AnnotationPoint,
  FormField,
  PageInfo,
  PageLink,
  PageTextContent,
  ViewerState,
} from "@vellum/core";
import { html, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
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
  onPointerStart: (pageIndex: number, point: AnnotationPoint, pressure?: number) => void;
  onPointerMove: (point: AnnotationPoint, pressure?: number) => void;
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
export const VIEWPORT_PAGE_GAP_PX = 20;
const VIEWPORT_PADDING_PX = 24;

function getPageHeightPx(page: PageInfo, viewerState: ViewerState): number {
  const swapped = viewerState.rotation === 90 || viewerState.rotation === 270;
  return Math.round((swapped ? page.width : page.height) * viewerState.zoom);
}

function sumSpanHeightPx(
  pages: PageInfo[],
  state: ViewerState,
  fromIdx: number,
  toIdx: number,
  viewMode: ViewMode,
): number {
  let height = 0;
  if (viewMode === "facing") {
    for (let i = fromIdx; i < toIdx; i += 2) {
      const p1 = pages[i];
      const p2 = i + 1 < toIdx ? pages[i + 1] : undefined;
      const h1 = p1 ? getPageHeightPx(p1, state) : 0;
      const h2 = p2 ? getPageHeightPx(p2, state) : 0;
      height += Math.max(h1, h2) + VIEWPORT_PAGE_GAP_PX;
    }
    return height;
  }
  for (let i = fromIdx; i < toIdx; i++) {
    const p = pages[i];
    if (p) height += getPageHeightPx(p, state) + VIEWPORT_PAGE_GAP_PX;
  }
  return height;
}

/**
 * Estimates the 1-indexed page number located at `scrollTop` from cumulative
 * page/row heights when a far jump lands inside a virtualized spacer (#288, #307).
 */
export function estimatePageAtScrollTop(
  scrollTop: number,
  viewportHeight: number,
  pages: PageInfo[],
  state: ViewerState,
  viewMode: ViewMode,
): number | null {
  if (pages.length === 0) return null;
  const targetY = Math.max(
    0,
    scrollTop - VIEWPORT_PADDING_PX + Math.min(viewportHeight * 0.25, 160),
  );
  let y = 0;
  if (viewMode === "facing") {
    for (let i = 0; i < pages.length; i += 2) {
      const p1 = pages[i];
      const p2 = pages[i + 1];
      const rowH = Math.max(
        p1 ? getPageHeightPx(p1, state) : 0,
        p2 ? getPageHeightPx(p2, state) : 0,
      );
      if (targetY < y + rowH + VIEWPORT_PAGE_GAP_PX) return i + 1;
      y += rowH + VIEWPORT_PAGE_GAP_PX;
    }
    return pages.length;
  }
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const h = p ? getPageHeightPx(p, state) : 0;
    if (targetY < y + h + VIEWPORT_PAGE_GAP_PX) return i + 1;
    y += h + VIEWPORT_PAGE_GAP_PX;
  }
  return pages.length;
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
  let startIdx = Math.max(0, center - VIEWPORT_WINDOW_RADIUS);
  let endIdx = Math.min(totalPages, center + VIEWPORT_WINDOW_RADIUS + 1);
  if (viewMode === "facing") {
    startIdx = startIdx & ~1;
    if (endIdx < totalPages && endIdx % 2 === 1) endIdx += 1;
  }
  const topSpacerPx = sumSpanHeightPx(pages, state, 0, startIdx, viewMode);
  const bottomSpacerPx = sumSpanHeightPx(pages, state, endIdx, totalPages, viewMode);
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
    const renderSlot = (page: PageInfo) => html`
        <div class="page-slot" data-page=${page.pageIndex} style=${getPageBoxStyle(page, st)}>
          <canvas></canvas>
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
      `;
    if (topSpacerPx === 0 && bottomSpacerPx === 0) {
      return doc.pages.slice(startIdx, endIdx).map(renderSlot);
    }
    const slots = repeat(doc.pages.slice(startIdx, endIdx), (page) => page.pageIndex, renderSlot);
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
