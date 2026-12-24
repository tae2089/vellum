import type {
  AnnotationPoint,
  FormField,
  PageInfo,
  PageTextContent,
  ViewerState,
} from "@vellum/core";
import { html, type TemplateResult } from "lit";
import type { AnnotationController } from "../controllers/annotation-controller.js";
import type { SearchController } from "../controllers/search-controller.js";
import { renderAnnotationLayer } from "./annotation-layer.js";
import { type FormFieldChangeHandler, renderFormLayer } from "./form-layer.js";
import { renderSearchHighlightLayer } from "./search-highlight-layer.js";
import { renderTextLayer } from "./text-layer.js";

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
    return doc.pages.map(
      (page) => html`
        <div class="page-slot" data-page=${page.pageIndex} style=${getPageBoxStyle(page, st)}>
          <canvas></canvas>
          ${renderSearchHighlightLayer(
            search.getMatchesForPage(page.pageIndex),
            search.activeIndex,
            st.rotation,
          )}
          ${renderTextLayer(pageTexts.get(page.pageIndex), st.zoom, st.rotation)}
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
