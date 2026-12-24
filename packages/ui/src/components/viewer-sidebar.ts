import type { DocumentInfo, OutlineItem } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";

export type SidebarTab = "thumbnails" | "outline";

export interface ViewerSidebarProps {
  document: DocumentInfo | null;
  currentPage: number;
  activeTab: SidebarTab;
  onSelectTab: (tab: SidebarTab) => void;
  onGoToPage: (pageNumber: number) => void;
}

function renderOutlineTree(
  items: OutlineItem[],
  onGoToPage: (pageNumber: number) => void,
): TemplateResult {
  if (!items.length) {
    return html`<p style="color: var(--vellum-text-muted); margin: 8px;">No outline</p>`;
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
            ${item.children.length ? renderOutlineTree(item.children, onGoToPage) : nothing}
          </li>
        `,
      )}
    </ul>
  `;
}

export function renderViewerSidebar(props: ViewerSidebarProps): TemplateResult {
  const { document: doc, currentPage, activeTab, onSelectTab, onGoToPage } = props;

  return html`
    <aside class="sidebar" part="sidebar">
      <div class="sidebar-tabs">
        <button
          class="sidebar-tab ${activeTab === "thumbnails" ? "active" : ""}"
          @click=${() => onSelectTab("thumbnails")}
        >
          Pages
        </button>
        <button
          class="sidebar-tab ${activeTab === "outline" ? "active" : ""}"
          @click=${() => onSelectTab("outline")}
        >
          Outline
        </button>
      </div>
      <div class="sidebar-content">
        ${
          activeTab === "thumbnails"
            ? doc?.pages.map(
                (page) => html`
                  <div
                    class="thumb-item ${currentPage === page.pageIndex + 1 ? "active" : ""}"
                    @click=${() => onGoToPage(page.pageIndex + 1)}
                  >
                    <canvas class="thumb-canvas" data-page=${page.pageIndex}></canvas>
                    <span>Page ${page.pageIndex + 1}</span>
                  </div>
                `,
              )
            : renderOutlineTree(doc?.outline ?? [], onGoToPage)
        }
      </div>
    </aside>
  `;
}
