import { type DocumentInfo, enMessages, type ViewerState } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { renderViewerSidebar } from "../src/components/viewer-sidebar.js";
import { renderViewerViewport } from "../src/components/viewer-viewport.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";

function countTemplates(node: unknown, marker: string): number {
  if (!node || typeof node !== "object") return 0;
  if (Array.isArray(node)) {
    return node.reduce((acc, item) => acc + countTemplates(item, marker), 0);
  }
  if (!("strings" in node) || !("values" in node)) return 0;
  const { strings, values } = node as { strings: readonly string[]; values: unknown[] };
  let total = strings.join("").includes(marker) ? 1 : 0;
  for (const v of values) {
    total += countTemplates(v, marker);
  }
  return total;
}

describe("viewer DOM virtualization for large documents (#225)", () => {
  const doc: DocumentInfo = {
    title: "huge.pdf",
    mimeType: "application/pdf",
    pageCount: 2000,
    pages: Array.from({ length: 2000 }, (_, pageIndex) => ({
      pageIndex,
      width: 612,
      height: 792,
      rotation: 0 as const,
    })),
    outline: [],
  };

  it("limits viewport page-slot and sidebar thumb-item DOM nodes", () => {
    const state: ViewerState = {
      loaded: true,
      loading: false,
      loadProgress: null,
      error: null,
      errorCode: null,
      document: doc,
      currentPage: 500,
      zoom: 1,
      rotation: 0,
      crossOriginIsolated: false,
    };

    const viewportTpl = renderViewerViewport({
      viewerState: state,
      loadingLabel: "Loading...",
      emptyHint: "",
      pageTexts: new Map(),
      pageFormFields: new Map(),
      pageLinks: new Map(),
      viewMode: "continuous",
      onGoToPage: () => undefined,
      onFormFieldChange: () => undefined,
      search: new SearchController(),
      annotations: new AnnotationController(),
      annotationHandlers: {
        onSelectAnnotation: () => undefined,
        onPointerStart: () => undefined,
        onPointerMove: () => undefined,
        onPointerEnd: () => undefined,
      },
    });
    expect(countTemplates(viewportTpl, 'class="page-slot"')).toBeLessThanOrEqual(55);
    expect(countTemplates(viewportTpl, 'class="page-spacer"')).toBe(2);

    const sidebarTpl = renderViewerSidebar({
      document: doc,
      messages: enMessages.ui,
      currentPage: 500,
      activeTab: "thumbnails",
      onSelectTab: () => undefined,
      onGoToPage: () => undefined,
      onRotatePage: () => undefined,
      onMovePage: () => undefined,
      onDeletePage: () => undefined,
      onExtractPage: () => undefined,
    });
    expect(countTemplates(sidebarTpl, 'class="thumb-item ')).toBeLessThanOrEqual(65);
    expect(countTemplates(sidebarTpl, 'class="thumb-spacer"')).toBe(2);
  });
});
