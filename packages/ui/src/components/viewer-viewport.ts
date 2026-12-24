import type { PageInfo, PageTextContent, ViewerState } from "@vellum/core";
import { html, type TemplateResult } from "lit";
import type { SearchController } from "../controllers/search-controller.js";
import { renderSearchHighlightLayer } from "./search-highlight-layer.js";
import { renderTextLayer } from "./text-layer.js";

export interface ViewerViewportProps {
  viewerState: ViewerState;
  loadingLabel: string;
  emptyHint: string;
  pageTexts: Map<number, PageTextContent>;
  search: SearchController;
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
  const { viewerState: st, loadingLabel, emptyHint, pageTexts, search } = props;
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
