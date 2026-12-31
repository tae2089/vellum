import type {
  AnnotationPoint,
  FormField,
  PageInfo,
  PageLink,
  PageTextContent,
  VellumLocale,
  ViewerState,
} from "@vellum-sdk/core";
import { formatErrorMessage, getMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { AnnotationController } from "../controllers/annotation-controller.js";
import type { AnnotationEdits } from "../controllers/annotation-edits.js";
import type { DraftHandlers } from "../controllers/annotation-pointer.js";
import { bindDraftPointer } from "../controllers/annotation-pointer.js";
import type { SearchController } from "../controllers/search-controller.js";
import { elementStyle } from "../styles/element-style.js";
import { type AnnotationActionsProps, renderAnnotationActions } from "./annotation-actions.js";
import { renderAnnotationLayer } from "./annotation-layer.js";
import { type FormFieldChangeHandler, renderFormLayer } from "./form-layer.js";
import { renderHwpInplaceLayer } from "./hwp-inplace-editor.js";
import { icon } from "./icons.js";
import { type LinkLayerOptions, renderLinkLayer } from "./link-layer.js";
import { markupClick, markupPress } from "./markup-selection.js";
import { renderMediaLayer } from "./media-layer.js";
import { renderSearchHighlightLayer } from "./search-highlight-layer.js";
import { renderTextLayer } from "./text-layer.js";
import type { ViewMode } from "./viewer-toolbar.js";
import { computeViewportWindow } from "./viewer-viewport-layout.js";
import {
  readViewportMetrics,
  VIEWPORT_PADDING_PX,
  VIEWPORT_PAGE_GAP_PX,
  type ViewportMetrics,
} from "./viewer-viewport-metrics.js";
import { renderXlsxFrozenPane } from "./xlsx-frozen-pane.js";

export {
  computeAnchoredZoomScrollTop,
  computePageScrollTop,
  estimatePageAtScrollTop,
} from "./viewer-viewport-layout.js";
export { readViewportMetrics, VIEWPORT_PADDING_PX, VIEWPORT_PAGE_GAP_PX, type ViewportMetrics };

export interface ViewportAnnotationHandlers {
  onSelectAnnotation: (id: string | null) => void;
  onPointerStart: DraftHandlers["onPointerStart"];
  onPointerMove: (point: AnnotationPoint, pressure?: number) => void;
  onPointerEnd: DraftHandlers["onPointerEnd"];
  actions?: Pick<AnnotationActionsProps, "onDelete" | "onReply">;
}

export interface ViewerViewportProps {
  viewerState: ViewerState;
  locale?: VellumLocale;
  loadErrorNotice?: string | null;
  loadingLabel: string;
  emptyHint: string;
  onOpenFileClick?: () => void;
  pageTexts: Map<number, PageTextContent>;
  pageFormFields: Map<number, FormField[]>;
  disableForms?: boolean;
  pageLinks: Map<number, PageLink[]>;
  linkOptions?: LinkLayerOptions;
  viewMode: ViewMode;
  onGoToPage: (pageNumber: number) => void;
  onFormFieldChange: FormFieldChangeHandler;
  search: SearchController;
  annotations: AnnotationController;
  edits?: AnnotationEdits;
  annotationHandlers: ViewportAnnotationHandlers;
}

function getPageBoxStyle(page: PageInfo, viewerState: ViewerState) {
  const swapped = viewerState.rotation === 90 || viewerState.rotation === 270;
  const w = Math.round((swapped ? page.height : page.width) * viewerState.zoom);
  const h = Math.round((swapped ? page.width : page.height) * viewerState.zoom);
  return { width: `${w}px`, height: `${h}px` };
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

  if (st?.loading) return renderLoading(loadingLabel, st);
  if (st?.error) {
    const prefix = getMessages(props.locale).ui.errorPrefix;
    const reason =
      props.loadErrorNotice ?? formatErrorMessage(st.errorCode ?? "UNKNOWN", props.locale);
    return html`
      <div class="start-state">
        <div class="start-paper failed" aria-hidden="true">${icon("warning")}</div>
        <div class="error-banner" role="alert"><strong>${prefix}</strong> ${reason}</div>
        ${openButton(props)}
      </div>
    `;
  }
  if (doc) {
    const { startIdx, endIdx, topSpacerPx, bottomSpacerPx } = computeViewportWindow(
      doc.pages,
      st,
      viewMode,
    );
    const isPdf = doc.mimeType === "application/pdf";
    // A removed or reused page layer may never receive lostpointercapture.
    const draftPage = annotations.draft?.pageIndex;
    if (draftPage !== undefined && (draftPage < startIdx || draftPage >= endIdx))
      annotations.draft = null;
    const renderSlot = (page: PageInfo) => html`
        <div class="page-slot" data-page=${page.pageIndex} ${elementStyle(getPageBoxStyle(page, st))}
          @pointerdown=${markupPress}
          @click=${markupClick(props.annotationHandlers.onSelectAnnotation)}
          @auxclick=${markupClick(props.annotationHandlers.onSelectAnnotation)}>
          <canvas width="0" height="0"></canvas>
          ${st.rotation === 0 ? renderXlsxFrozenPane(page) : nothing}
          ${renderSearchHighlightLayer(
            search.getMatchesForPage(page.pageIndex),
            search.activeIndex,
            st.rotation,
          )}
          ${renderTextLayer(pageTexts.get(page.pageIndex), st.zoom, st.rotation, page)}
          ${renderLinkLayer(pageLinks.get(page.pageIndex), st.rotation, onGoToPage, props.linkOptions)}
          ${renderMediaLayer(page, st.rotation, props.locale)}
          ${renderHwpInplaceLayer({
            doc,
            page,
            zoom: st.zoom,
            rotation: st.rotation,
            annotations,
            messages: getMessages(props.locale).ui,
          })}
          ${renderFormLayer(
            pageFormFields.get(page.pageIndex),
            st.rotation,
            onFormFieldChange,
            Boolean(annotations.permissions?.readOnly),
            props.disableForms,
          )}
          ${renderAnnotationLayer({
            mimeType: doc.mimeType,
            pageIndex: page.pageIndex,
            pageRotation: page.rotation,
            pageWidth: page.width,
            pageHeight: page.height,
            annotations: annotations.getForPage(page.pageIndex),
            selectedId: annotations.selectedId,
            tool: annotations.tool,
            rotation: st.rotation,
            zoom: st.zoom,
            draft: annotations.draft,
            cursor: annotations.cursor,
            isCurrentPage: st.currentPage === page.pageIndex + 1,
            pageCount: doc.pages.length,
            onGoToPage,
            edits: props.edits,
            messages: getMessages(props.locale).ui,
            onSelectAnnotation: props.annotationHandlers.onSelectAnnotation,
            ...bindDraftPointer(annotations, page.pageIndex, props.annotationHandlers),
          })}
          ${
            isPdf
              ? renderAnnotationActions({
                  page,
                  rotation: st.rotation,
                  annotations,
                  edits: props.edits,
                  messages: getMessages(props.locale).ui,
                  ...props.annotationHandlers.actions,
                })
              : nothing
          }
        </div>
      `;
    if (topSpacerPx === 0 && bottomSpacerPx === 0) {
      return doc.pages.slice(startIdx, endIdx).map(renderSlot);
    }
    const slots = repeat(doc.pages.slice(startIdx, endIdx), (page) => page.pageIndex, renderSlot);
    return html`
      ${topSpacerPx > 0 ? html`<div class="page-spacer" ${elementStyle({ height: `${topSpacerPx}px` })}></div>` : ""}
      ${slots}
      ${bottomSpacerPx > 0 ? html`<div class="page-spacer" ${elementStyle({ height: `${bottomSpacerPx}px` })}></div>` : ""}
    `;
  }
  return html`
    <div class="empty-state start-state">
      <div class="start-papers" aria-hidden="true"><i></i><i></i><i></i></div>
      <strong>${getMessages(props.locale).ui.emptyTitle}</strong>
      <p>${emptyHint}</p>
      ${openButton(props)}
    </div>
  `;
}

function openButton({ onOpenFileClick, locale }: ViewerViewportProps) {
  if (!onOpenFileClick) return nothing;
  return html`<button type="button" class="text-btn primary-btn" @click=${onOpenFileClick}>${getMessages(locale).ui.openFile}</button>`;
}

/** The outline of a page, so that the view does not jump when the document arrives. */
function renderLoading(label: string, state: ViewerState) {
  const ratio = state.loadProgress?.ratio;
  return html`
    <div class="loading-page" aria-hidden="true">${[40, 100, 96, 72, 100, 88].map((width) => html`<i ${elementStyle({ width: `${width}%` })}></i>`)}</div>
    <div class="empty-state loading-state">
      ${label}
      <div class="loading-track ${ratio === null || ratio === undefined ? "unknown" : ""}" aria-hidden="true">
        <i ${elementStyle({ width: `${Math.round((ratio ?? 0.35) * 100)}%` })}></i>
      </div>
    </div>
  `;
}
