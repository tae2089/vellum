import type { PageLink, ViewerState } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderLinkLayer } from "../src/components/link-layer.js";
import { renderViewerViewport } from "../src/components/viewer-viewport.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { SearchController } from "../src/controllers/search-controller.js";
import { computeFitPageZoom } from "../src/controllers/viewport-dom.js";

function collectMarkupText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(collectMarkupText).join("");
  if (value && typeof value === "object" && "strings" in value) {
    const tpl = value as { strings: TemplateStringsArray; values: unknown[] };
    let out = "";
    for (let i = 0; i < tpl.strings.length; i++) {
      out += tpl.strings[i] ?? "";
      if (i < tpl.values.length) out += collectMarkupText(tpl.values[i]);
    }
    return out;
  }
  return "";
}

describe("Phase 8 UI helpers", () => {
  it("renders internal page buttons and safe http(s) links while blocking javascript: URIs", () => {
    const links: PageLink[] = [
      {
        id: "l1",
        pageIndex: 0,
        rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
        uri: null,
        destPageIndex: 1,
      },
      {
        id: "l2",
        pageIndex: 0,
        rect: { left: 0.1, top: 0.2, width: 0.2, height: 0.05 },
        uri: "https://example.com",
        destPageIndex: null,
      },
      {
        id: "l3",
        pageIndex: 0,
        rect: { left: 0.1, top: 0.3, width: 0.2, height: 0.05 },
        uri: "javascript:alert(1)",
        destPageIndex: null,
      },
    ];
    const html = collectMarkupText(renderLinkLayer(links, 0, vi.fn()));
    expect(html).toContain("data-dest-page=1");
    expect(html).toContain("href=https://example.com");
    expect(html).not.toContain("javascript:");
  });

  it("filters viewport pages to current page in single view mode", () => {
    const st: ViewerState = {
      loaded: true,
      loading: false,
      loadProgress: null,
      error: null,
      errorCode: null,
      document: {
        title: "doc.pdf",
        mimeType: "application/pdf",
        pageCount: 3,
        pages: [
          { pageIndex: 0, width: 500, height: 700, rotation: 0 },
          { pageIndex: 1, width: 500, height: 700, rotation: 0 },
          { pageIndex: 2, width: 500, height: 700, rotation: 0 },
        ],
        outline: [],
      },
      currentPage: 2,
      zoom: 1,
      rotation: 0,
      crossOriginIsolated: true,
    };

    const single = renderViewerViewport({
      viewerState: st,
      loadingLabel: "loading",
      emptyHint: "empty",
      pageTexts: new Map(),
      pageFormFields: new Map(),
      pageLinks: new Map(),
      viewMode: "single",
      onGoToPage: vi.fn(),
      onFormFieldChange: vi.fn(),
      search: new SearchController(),
      annotations: new AnnotationController(),
      annotationHandlers: {
        onSelectAnnotation: vi.fn(),
        onPointerStart: vi.fn(),
        onPointerMove: vi.fn(),
        onPointerEnd: vi.fn(),
      },
    });
    expect(Array.isArray(single)).toBe(true);
    expect((single as unknown[]).length).toBe(1);
    expect(collectMarkupText(single)).toContain("data-page=1");
  });

  it("computes fit-page zoom constrained by both viewport width and height", () => {
    const fakeRoot = {
      querySelector: () => ({ clientWidth: 664, clientHeight: 464 }),
    } as unknown as ParentNode;
    const zoom = computeFitPageZoom(fakeRoot, { width: 600, height: 800 }, 0);
    expect(zoom).toBeCloseTo(0.5, 4);
  });
});
