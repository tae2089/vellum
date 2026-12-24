import type {
  Annotation,
  AnnotationStatus,
  DocumentInfo,
  OutlineItem,
  VellumUiMessages,
} from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import {
  type AnnotationReviewPanelProps,
  renderAnnotationReviewPanel,
} from "./annotation-review-panel.js";

export type SidebarTab = "thumbnails" | "outline" | "comments";

export interface ViewerSidebarProps {
  document: DocumentInfo | null;
  messages: VellumUiMessages;
  currentPage: number;
  activeTab: SidebarTab;
  reviewPanel?: Omit<AnnotationReviewPanelProps, "messages">;
  onSelectTab: (tab: SidebarTab) => void;
  onGoToPage: (pageNumber: number) => void;
  onRotatePage: (pageIndex: number) => void;
  onMovePage: (fromIndex: number, toIndex: number) => void;
  onDeletePage: (pageIndex: number) => void;
  onExtractPage: (pageIndex: number) => void;
}

export type { Annotation, AnnotationStatus };

function renderOutlineTree(
  items: OutlineItem[],
  noOutlineLabel: string,
  onGoToPage: (pageNumber: number) => void,
): TemplateResult {
  if (!items.length) {
    return html`<p style="color: var(--vellum-text-muted); margin: 8px;">${noOutlineLabel}</p>`;
  }

  return html`
    <ul class="outline-list">
      ${items.map(
        (item) => html`
          <li>
            <button
              class="outline-btn"
              @click=${() => item.pageIndex !== null && onGoToPage(item.pageIndex + 1)}
            >
              ${item.title}
            </button>
            ${item.children.length ? renderOutlineTree(item.children, noOutlineLabel, onGoToPage) : nothing}
          </li>
        `,
      )}
    </ul>
  `;
}

export function renderViewerSidebar(props: ViewerSidebarProps): TemplateResult {
  const { document: doc, messages, currentPage, activeTab, onSelectTab, onGoToPage } = props;
  const isPdf = doc?.mimeType === "application/pdf";

  return html`
    <aside class="sidebar" part="sidebar" aria-label=${messages.pages}>
      <div class="sidebar-tabs" role="tablist" aria-label=${messages.pages}>
        <button
          class="sidebar-tab ${activeTab === "thumbnails" ? "active" : ""}"
          role="tab"
          aria-selected=${activeTab === "thumbnails" ? "true" : "false"}
          @click=${() => onSelectTab("thumbnails")}
        >
          ${messages.pages}
        </button>
        <button
          class="sidebar-tab ${activeTab === "outline" ? "active" : ""}"
          role="tab"
          aria-selected=${activeTab === "outline" ? "true" : "false"}
          @click=${() => onSelectTab("outline")}
        >
          ${messages.outline}
        </button>
        <button
          class="sidebar-tab ${activeTab === "comments" ? "active" : ""}"
          role="tab"
          aria-selected=${activeTab === "comments" ? "true" : "false"}
          @click=${() => onSelectTab("comments")}
        >
          ${messages.comments}
        </button>
      </div>
      <div class="sidebar-content" role="tabpanel">
        ${
          activeTab === "comments" && props.reviewPanel
            ? renderAnnotationReviewPanel({ ...props.reviewPanel, messages })
            : activeTab === "thumbnails"
              ? doc?.pages.map(
                  (page) => html`
                  <div
                    class="thumb-item ${currentPage === page.pageIndex + 1 ? "active" : ""}"
                    data-thumb-page=${page.pageIndex}
                    @click=${() => onGoToPage(page.pageIndex + 1)}
                  >
                    <canvas class="thumb-canvas" data-page=${page.pageIndex}></canvas>
                    <span>${messages.page} ${page.pageIndex + 1}</span>
                    ${
                      isPdf
                        ? html`
                            <div
                              class="thumb-actions"
                              @click=${(e: Event) => e.stopPropagation()}
                            >
                              <button
                                class="thumb-action-btn"
                                data-page-action="move-up"
                                title=${messages.movePageUp}
                                aria-label=${messages.movePageUp}
                                ?disabled=${page.pageIndex === 0}
                                @click=${() => props.onMovePage(page.pageIndex, page.pageIndex - 1)}
                              >
                                ↑
                              </button>
                              <button
                                class="thumb-action-btn"
                                data-page-action="move-down"
                                title=${messages.movePageDown}
                                aria-label=${messages.movePageDown}
                                ?disabled=${page.pageIndex >= doc.pageCount - 1}
                                @click=${() => props.onMovePage(page.pageIndex, page.pageIndex + 1)}
                              >
                                ↓
                              </button>
                              <button
                                class="thumb-action-btn"
                                data-page-action="rotate"
                                title=${messages.rotatePage}
                                aria-label=${messages.rotatePage}
                                @click=${() => props.onRotatePage(page.pageIndex)}
                              >
                                ↻
                              </button>
                              <button
                                class="thumb-action-btn"
                                data-page-action="extract"
                                title=${messages.extractPage}
                                aria-label=${messages.extractPage}
                                @click=${() => props.onExtractPage(page.pageIndex)}
                              >
                                ⤓
                              </button>
                              <button
                                class="thumb-action-btn danger"
                                data-page-action="delete"
                                title=${messages.deletePage}
                                aria-label=${messages.deletePage}
                                ?disabled=${doc.pageCount <= 1}
                                @click=${() => props.onDeletePage(page.pageIndex)}
                              >
                                ×
                              </button>
                            </div>
                          `
                        : nothing
                    }
                  </div>
                `,
                )
              : renderOutlineTree(doc?.outline ?? [], messages.noOutline, onGoToPage)
        }
      </div>
    </aside>
  `;
}
