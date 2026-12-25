import type {
  AnnotationPoint,
  FormField,
  PageInfo,
  PageLink,
  PageTextContent,
  Rotation,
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
export const VIEWPORT_PADDING_PX = 24;

function getPageHeightPxForZoom(page: PageInfo, zoom: number, rotation: Rotation): number {
  const swapped = rotation === 90 || rotation === 270;
  return Math.round((swapped ? page.width : page.height) * zoom);
}

function getPageHeightPx(page: PageInfo, viewerState: ViewerState): number {
  return getPageHeightPxForZoom(page, viewerState.zoom, viewerState.rotation);
}

function rowHeightAt(
  pages: PageInfo[],
  rowStart: number,
  zoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
): number {
  const p1 = pages[rowStart];
  const h1 = p1 ? getPageHeightPxForZoom(p1, zoom, rotation) : 0;
  if (viewMode !== "facing") return h1;
  const p2 = pages[rowStart + 1];
  const h2 = p2 ? getPageHeightPxForZoom(p2, zoom, rotation) : 0;
  return Math.max(h1, h2);
}

/** Computes exact scrollTop for a 1-indexed page without scaling fixed padding or gaps (#503, #535). */
export function computePageScrollTop(
  pageNumber: number,
  pages: PageInfo[],
  zoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
): number {
  if (pages.length === 0 || pageNumber <= 1 || viewMode === "single") return 0;
  const step = viewMode === "facing" ? 2 : 1;
  const targetIdx = Math.min(pages.length - 1, Math.max(0, pageNumber - 1));
  let top = VIEWPORT_PADDING_PX;
  for (let i = 0; i + step <= targetIdx; i += step) {
    top += rowHeightAt(pages, i, zoom, rotation, viewMode) + VIEWPORT_PAGE_GAP_PX;
  }
  return top;
}

/** Scales only the offset inside the focal page row while keeping fixed gaps unscaled (#503). */
export function computeAnchoredZoomScrollTop(
  pages: PageInfo[],
  oldZoom: number,
  newZoom: number,
  rotation: Rotation,
  viewMode: ViewMode,
  prevScrollTop: number,
  viewportHeight: number,
  anchorY?: number,
): number {
  if (pages.length === 0 || viewMode === "single" || !(oldZoom > 0) || !(newZoom > 0)) {
    return prevScrollTop;
  }
  const ay = anchorY ?? viewportHeight / 2;
  const focalY = Math.max(0, prevScrollTop + ay);
  const step = viewMode === "facing" ? 2 : 1;
  let oldTop = VIEWPORT_PADDING_PX;
  let newTop = VIEWPORT_PADDING_PX;
  for (let i = 0; i < pages.length; i += step) {
    const oldH = rowHeightAt(pages, i, oldZoom, rotation, viewMode);
    const newH = rowHeightAt(pages, i, newZoom, rotation, viewMode);
    const oldEnd = oldTop + oldH;
    const isLast = i + step >= pages.length;
    if (focalY <= oldEnd + VIEWPORT_PAGE_GAP_PX || isLast) {
      const clampedInRow = Math.min(oldH + VIEWPORT_PAGE_GAP_PX, Math.max(0, focalY - oldTop));
      const newFocalY =
        clampedInRow <= oldH && oldH > 0
          ? newTop + clampedInRow * (newH / oldH)
          : newTop + newH + (clampedInRow - oldH);
      return Math.max(0, Math.round(newFocalY - ay));
    }
    oldTop += oldH + VIEWPORT_PAGE_GAP_PX;
    newTop += newH + VIEWPORT_PAGE_GAP_PX;
  }
  return Math.max(0, Math.round(newTop - ay));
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
          ${renderFormLayer(
            pageFormFields.get(page.pageIndex),
            st.rotation,
            onFormFieldChange,
            Boolean(annotations.permissions?.readOnly),
          )}
          ${renderAnnotationLayer({
            pageIndex: page.pageIndex,
            annotations: annotations.getForPage(page.pageIndex),
            selectedId: annotations.selectedId,
            tool: annotations.tool,
            rotation: st.rotation,
            zoom: st.zoom,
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
