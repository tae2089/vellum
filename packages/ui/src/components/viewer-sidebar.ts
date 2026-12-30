import type {
  Annotation,
  AnnotationStatus,
  DocumentInfo,
  OutlineItem,
  PageInfo,
  Rotation,
  VellumUiMessages,
} from "@vellum/core";
import { isAllowedExternalDomain } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { handleRovingTabKeyDown } from "../controllers/a11y-controller.js";
import { handleThumbnailKey, scrollThumbnailPanel } from "../controllers/thumbnail-navigation.js";
import { estimateThumbItemHeight, thumbnailScale } from "../controllers/viewport-cache-helpers.js";

function sumThumbRangeHeight(
  pages: readonly PageInfo[],
  from: number,
  to: number,
  rotation: Rotation | undefined,
): number {
  let total = 0;
  for (let i = from; i < to; i++) {
    const p = pages[i];
    if (p) total += estimateThumbItemHeight(p, rotation);
  }
  return total;
}

import { elementStyle } from "../styles/element-style.js";
import {
  type AnnotationReviewPanelProps,
  renderAnnotationReviewPanel,
} from "./annotation-review-panel.js";
import { handleExternalClick, type LinkLayerOptions } from "./link-layer.js";

export type SidebarTab = "thumbnails" | "outline" | "comments";

const THUMB_VIRTUALIZE_THRESHOLD = 60;
const THUMB_WINDOW_RADIUS = 30;

export interface ViewerSidebarProps {
  permissions?: import("@vellum/core").EffectiveUiPermissions;
  document: DocumentInfo | null;
  messages: VellumUiMessages;
  linkOptions?: LinkLayerOptions;
  currentPage: number;
  rotation?: Rotation;
  activeTab: SidebarTab;
  readOnly?: boolean;
  thumbWindowCenterPage?: number | null;
  onThumbScroll?: (scrollTop: number, clientHeight: number) => void;
  onThumbFocus?: (pageNumber: number) => void;
  reviewPanel?: Omit<AnnotationReviewPanelProps, "messages">;
  onSelectTab: (tab: SidebarTab) => void;
  onGoToPage: (pageNumber: number) => void;
  onRotatePage: (pageIndex: number) => void;
  onMovePage: (fromIndex: number, toIndex: number) => void;
  onDeletePage: (pageIndex: number, trigger: HTMLButtonElement) => void;
  onExtractPage: (pageIndex: number, trigger: HTMLButtonElement) => void;
}

export type { Annotation, AnnotationStatus };

function renderOutlineTarget(item: OutlineItem, props: ViewerSidebarProps) {
  if (item.pageIndex !== null) {
    const pageNumber = item.pageIndex + 1;
    return html`<button type="button" class="outline-btn" @click=${() => props.onGoToPage(pageNumber)}>
      ${item.title}
    </button>`;
  }
  const uri = item.uri?.trim();
  const style = {
    display: "block",
    "box-sizing": "border-box",
    "font-size": "11.5px",
    "overflow-wrap": "anywhere",
  };
  if (
    !uri ||
    !/^https?:\/\//i.test(uri) ||
    !isAllowedExternalDomain(uri, props.linkOptions?.allowedDomains)
  ) {
    return html`<span class="outline-btn" ${elementStyle(style)}>${item.title}</span>`;
  }
  const link = { uri, pageIndex: props.currentPage - 1 };
  const activate = (event: Event) => handleExternalClick(link, event, props.linkOptions);
  return html`<a
    class="outline-btn"
    href=${uri}
    target="_blank"
    rel="noopener noreferrer"
    ${elementStyle({ ...style, color: "var(--vellum-accent)" })}
    @click=${activate}
    @auxclick=${(event: MouseEvent) => {
      if (event.button === 1) activate(event);
    }}
  >${item.title || uri}</a>`;
}

function renderOutlineTree(items: OutlineItem[], props: ViewerSidebarProps): TemplateResult {
  if (!items.length) {
    return html`<p class="outline-empty">${props.messages.noOutline}</p>`;
  }

  return html`
    <ul class="outline-list">
      ${items.map(
        (item) => html`
          <li>
            ${renderOutlineTarget(item, props)}
            ${item.children.length ? renderOutlineTree(item.children, props) : nothing}
          </li>
        `,
      )}
    </ul>
  `;
}

// Reserve the final CSS size so earlier thumbnails cannot push the scroll target out of view.
function thumbnailStyle(page: PageInfo, rotation: Rotation = 0) {
  const scale = thumbnailScale(page, rotation);
  const swapped = rotation === 90 || rotation === 270;
  const width = Math.max(1, Math.round((swapped ? page.height : page.width) * scale));
  const height = Math.max(1, Math.round((swapped ? page.width : page.height) * scale));
  return { width: `${width}px`, height: `${height}px` };
}

function renderThumbnailButton(page: PageInfo, total: number, props: ViewerSidebarProps) {
  const pageNumber = page.pageIndex + 1;
  return html`
    <button
      type="button"
      class="thumb-select"
      aria-current=${props.currentPage === pageNumber ? "page" : nothing}
      @click=${() => props.onGoToPage(pageNumber)}
      @keydown=${(event: KeyboardEvent) =>
        handleThumbnailKey(event, pageNumber, total, props.onThumbFocus)}
    >
      <canvas
        aria-hidden="true"
        class="thumb-canvas"
        data-page=${page.pageIndex}
        ${elementStyle(thumbnailStyle(page, props.rotation))}
      ></canvas>
      <span>${props.messages.page} ${pageNumber}</span>
    </button>
  `;
}

export function renderViewerSidebar(props: ViewerSidebarProps): TemplateResult {
  const { document: doc, messages, currentPage, activeTab, onSelectTab } = props;
  const isPdf = doc?.mimeType === "application/pdf";
  const locked = props.permissions?.canModify === false;
  const canMoveTo = (index: number) => !locked && index >= 0 && index < (doc?.pageCount ?? 0);
  const canDelete = !locked && (doc?.pageCount ?? 0) > 1;

  const tabs = [
    { id: "thumbnails", label: messages.pages },
    { id: "outline", label: messages.outline },
    ...(props.reviewPanel ? [{ id: "comments", label: messages.comments } as const] : []),
  ] as const;
  const onTabKeyDown = (event: KeyboardEvent) => {
    const bar = event.currentTarget as HTMLElement;
    const buttons = Array.from(bar.querySelectorAll<HTMLElement>('[role="tab"]'));
    const focused = buttons.indexOf(event.target as HTMLElement);
    if (focused < 0) return;
    if (activeTab === "thumbnails" && tabs[focused].id === activeTab && doc?.pages.length) {
      if (event.key === "ArrowDown") {
        handleThumbnailKey(event, currentPage - 1, doc.pages.length, props.onThumbFocus);
        return;
      }
    }
    handleRovingTabKeyDown(buttons, focused, event, (idx) => {
      onSelectTab(tabs[idx].id);
    });
  };

  return html`
    <aside class="sidebar" part="sidebar" aria-label=${messages.pages}>
      <div class="sidebar-tabs" role="tablist" aria-label=${messages.pages} @keydown=${onTabKeyDown}>
        ${tabs.map(({ id, label }) => {
          const selected = activeTab === id;
          return html`
            <button
              id=${`sidebar-tab-${id}`}
              class="sidebar-tab ${selected ? "active" : ""}"
              role="tab"
              tabindex=${selected ? 0 : -1}
              aria-selected=${String(selected)}
              aria-controls="sidebar-panel"
              @click=${() => onSelectTab(id)}
            >
              ${label}
            </button>
          `;
        })}
      </div>
      <div
        id="sidebar-panel"
        class="sidebar-content"
        role="tabpanel"
        tabindex=${activeTab === "thumbnails" ? "-1" : nothing}
        aria-labelledby=${`sidebar-tab-${activeTab}`}
        @scroll=${(e: Event) => {
          if (activeTab !== "thumbnails") return;
          scrollThumbnailPanel(e.currentTarget as HTMLElement, props.onThumbScroll);
        }}
      >
        ${
          activeTab === "comments" && props.reviewPanel
            ? renderAnnotationReviewPanel({ ...props.reviewPanel, messages })
            : activeTab === "thumbnails"
              ? (() => {
                  if (!doc) return nothing;
                  const total = doc.pages.length;
                  let startIdx = 0;
                  let endIdx = total;
                  if (total > THUMB_VIRTUALIZE_THRESHOLD) {
                    const center = Math.max(
                      0,
                      Math.min(total - 1, (props.thumbWindowCenterPage ?? currentPage) - 1),
                    );
                    startIdx = Math.max(0, center - THUMB_WINDOW_RADIUS);
                    endIdx = Math.min(total, center + THUMB_WINDOW_RADIUS + 1);
                  }
                  const topPx = sumThumbRangeHeight(doc.pages, 0, startIdx, props.rotation);
                  const bottomPx = sumThumbRangeHeight(doc.pages, endIdx, total, props.rotation);
                  const items = repeat(
                    doc.pages.slice(startIdx, endIdx),
                    (page) => page.pageIndex,
                    (page) => html`
                  <div
                    class="thumb-item ${currentPage === page.pageIndex + 1 ? "active" : ""}"
                    data-thumb-page=${page.pageIndex}
                  >
                    ${renderThumbnailButton(page, total, props)}
                    ${
                      isPdf && !props.readOnly
                        ? html`
                            <div class="thumb-actions">
                              <button
                                class="thumb-action-btn"
                                data-page-action="move-up"
                                title=${messages.movePageUp}
                                aria-label=${messages.movePageUp}
                                ?disabled=${!canMoveTo(page.pageIndex - 1)}
                                @click=${() => props.onMovePage(page.pageIndex, page.pageIndex - 1)}
                              >
                                ↑
                              </button>
                              <button
                                class="thumb-action-btn"
                                data-page-action="move-down"
                                title=${messages.movePageDown}
                                aria-label=${messages.movePageDown}
                                ?disabled=${!canMoveTo(page.pageIndex + 1)}
                                @click=${() => props.onMovePage(page.pageIndex, page.pageIndex + 1)}
                              >
                                ↓
                              </button>
                              <button
                                class="thumb-action-btn"
                                data-page-action="rotate"
                                ?disabled=${locked}
                                title=${messages.rotatePage}
                                aria-label=${messages.rotatePage}
                                @click=${() => props.onRotatePage(page.pageIndex)}
                              >
                                ↻
                              </button>
                              <button
                                class="thumb-action-btn"
                                data-page-action="extract"
                                ?disabled=${props.permissions?.canCopy === false}
                                title=${messages.extractPage}
                                aria-label=${messages.extractPage}
                                @click=${(event: MouseEvent) => props.onExtractPage(page.pageIndex, event.currentTarget as HTMLButtonElement)}
                              >
                                ⤓
                              </button>
                              <button
                                class="thumb-action-btn danger"
                                data-page-action="delete"
                                title=${messages.deletePage}
                                aria-label=${messages.deletePage}
                                ?disabled=${!canDelete}
                                @click=${(event: MouseEvent) => props.onDeletePage(page.pageIndex, event.currentTarget as HTMLButtonElement)}
                              >
                                ×
                              </button>
                            </div>
                          `
                        : nothing
                    }
                    ${
                      isPdf && props.readOnly
                        ? html`
                            <div class="thumb-actions">
                              <button
                                class="thumb-action-btn"
                                data-page-action="extract"
                                ?disabled=${props.permissions?.canCopy === false}
                                title=${messages.extractPage}
                                aria-label=${messages.extractPage}
                                @click=${(event: MouseEvent) => props.onExtractPage(page.pageIndex, event.currentTarget as HTMLButtonElement)}
                              >⤓</button>
                            </div>
                          `
                        : nothing
                    }
                  </div>
                `,
                  );
                  return html`
                    ${topPx > 0 ? html`<div class="thumb-spacer" ${elementStyle({ height: `${topPx}px` })}></div>` : nothing}
                    ${items}
                    ${bottomPx > 0 ? html`<div class="thumb-spacer" ${elementStyle({ height: `${bottomPx}px` })}></div>` : nothing}
                  `;
                })()
              : renderOutlineTree(doc?.outline ?? [], props)
        }
      </div>
    </aside>
  `;
}
