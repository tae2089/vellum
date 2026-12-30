import { koMessages, type PageInfo, type PageTextContent } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { renderAttachmentList } from "../src/components/attachment-panel.js";
import { renderLayerList } from "../src/components/layer-panel.js";
import { renderSearchBar } from "../src/components/search-bar.js";
import { renderTextLayer } from "../src/components/text-layer.js";
import {
  computeAnchoredZoomScrollTop,
  computePageScrollTop,
  estimatePageAtScrollTop,
} from "../src/components/viewer-viewport.js";
import { SearchController } from "../src/controllers/search-controller.js";
import { triggerViewerRerender } from "../src/controllers/viewer-lifecycle.js";
import { restorePaneDocument } from "../src/controllers/workspace-tab-snapshot.js";
import { viewerStyles } from "../src/styles/viewer-styles.js";
import type { VellumViewerElement } from "../src/vellum-viewer.js";
import { renderedStyles } from "./element-style-fixture.js";

function makePages(count: number, height = 800): PageInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    pageIndex: i,
    width: 600,
    height,
    rotation: 0 as const,
  }));
}

describe("Batch 14 UI: zoom anchor, view mode page keep, search-redact, IME, split view, i18n, text-layer", () => {
  it("#503 keeps page 400 anchored at exact scrollTop on 2x zoom in a 500-page doc", () => {
    const pages = makePages(500, 800);
    // Page 400 top at zoom 1 = 24 + 399 * 820; offset 100px inside page 400, anchor at viewport center (300)
    const prevScrollTop = 24 + 399 * 820 + 100;
    const nextScrollTop = computeAnchoredZoomScrollTop(
      pages,
      1,
      2,
      0,
      "continuous",
      prevScrollTop,
      600,
      300,
    );
    // Focal point at zoom 1 is 400px into page 400 -> 800px into page 400 at zoom 2 -> top = 24 + 399*1620 + 800 - 300
    expect(nextScrollTop).toBe(24 + 399 * 1620 + 500);

    const detected = estimatePageAtScrollTop(
      nextScrollTop,
      600,
      pages,
      {
        loaded: true,
        loading: false,
        loadProgress: null,
        error: null,
        errorCode: null,
        document: { title: "500p", mimeType: "application/pdf", pageCount: 500, pages },
        currentPage: 400,
        zoom: 2,
        rotation: 0,
      },
      "continuous",
    );
    expect(detected).toBe(400);
  });

  it("#535 restores exact scrollTop for current page across continuous/facing/rotation", async () => {
    const pages = makePages(50, 800);
    const vp = { scrollTop: 0 };
    const setCurrentPage = vi.fn();
    const engine = {
      getState: () => ({
        loaded: true,
        document: { title: "50p", mimeType: "application/pdf", pageCount: 50, pages },
        currentPage: 30,
        zoom: 1,
        rotation: 0 as const,
      }),
      setCurrentPage,
    };
    const renderRoot = {
      querySelector: (sel: string) => (sel === ".viewport" ? vp : null),
    } as unknown as HTMLElement;
    const renderer = { clearPageCache: vi.fn(), renderThumbnails: vi.fn(async () => {}) };

    triggerViewerRerender(
      renderer as never,
      renderRoot,
      engine as never,
      undefined,
      Promise.resolve(true),
      () => {},
      "facing",
    );
    await Promise.resolve();
    expect(vp.scrollTop).toBe(computePageScrollTop(30, pages, 1, 0, "facing"));
    expect(setCurrentPage).toHaveBeenCalledWith(30);
  });

  it("#560 clears stale matches when query or search options change", () => {
    const search = new SearchController();
    search.setResult({
      query: "kim",
      matches: [
        {
          pageIndex: 0,
          text: "kim",
          rects: [{ left: 0.1, top: 0.1, width: 0.1, height: 0.02 }],
        },
      ],
    });
    expect(search.total).toBe(1);
    search.setQuery("e");
    expect(search.total).toBe(0);
    expect(search.hasSearched).toBe(false);

    search.setResult({
      query: "kim",
      matches: [
        {
          pageIndex: 0,
          text: "kim",
          rects: [{ left: 0.1, top: 0.1, width: 0.1, height: 0.02 }],
        },
      ],
    });
    search.toggleWholeWord();
    expect(search.total).toBe(0);
    expect(search.hasSearched).toBe(false);
  });

  it("#562 ignores Enter and Escape during Korean IME composition in search bar & shortcuts", async () => {
    const { resolveViewerShortcut } = await import("../src/controllers/keyboard-controller.js");
    expect(resolveViewerShortcut({ key: "Escape", isComposing: true })).toBeNull();
    expect(resolveViewerShortcut({ key: "Escape", keyCode: 229 })).toBeNull();
    expect(resolveViewerShortcut({ key: "Escape", isComposing: false })).toBe("escape");

    const onSubmit = vi.fn();
    const onClose = vi.fn();
    const tpl = renderSearchBar({
      query: "한글",
      activeIndex: -1,
      total: 0,
      hasSearched: false,
      wholeWord: false,
      regex: false,
      messages: koMessages.ui,
      onQueryChange: () => {},
      onToggleWholeWord: () => {},
      onToggleRegex: () => {},
      onSubmitSearch: onSubmit,
      onNext: () => {},
      onPrev: () => {},
      onRedactMatches: () => {},
      onClose,
    });
    const keydownHandler = tpl.values.find(
      (v) => typeof v === "function" && v.name === "handleKeyDown",
    ) as ((e: KeyboardEvent) => void) | undefined;
    expect(keydownHandler).toBeDefined();
    keydownHandler?.({
      key: "Enter",
      isComposing: true,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    keydownHandler?.({
      key: "Escape",
      keyCode: 229,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    keydownHandler?.({
      key: "Enter",
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("#602 loads File-opened primary tab into secondary split-view pane", async () => {
    const file = new File([new Uint8Array([37, 80, 68, 70])], "k.pdf", {
      type: "application/pdf",
    });
    const secLoad = vi.fn(async () => {});
    const primaryViewer = {
      getLastLoadedSource: () => file,
      getLastLoadedOptions: () => undefined,
      getEngine: () => ({
        getState: () => ({
          loaded: true,
          document: {
            title: "k.pdf",
            mimeType: "application/pdf",
            pageCount: 1,
            pages: makePages(1),
          },
          currentPage: 1,
          zoom: 1,
          rotation: 0,
        }),
        isDocumentDirty: () => false,
        listAnnotations: async () => [],
      }),
    } as unknown as VellumViewerElement;
    const secViewer = {
      loadDocument: secLoad,
      clearDocument: vi.fn(),
    } as unknown as VellumViewerElement;

    await restorePaneDocument(
      secViewer,
      primaryViewer,
      { id: "tab-1", title: "k.pdf", src: "" },
      "tab-1",
      new Map(),
    );
    expect(secLoad).toHaveBeenCalledTimes(1);
    expect((secLoad.mock.calls[0] as unknown[])[0]).toBeInstanceOf(File);
  });

  it("#603 renders Korean empty states for layers and attachments when Korean bundle is passed", () => {
    const layerTpl = renderLayerList([], () => {}, koMessages.ui);
    const attTpl = renderAttachmentList([], () => {}, koMessages.ui);
    expect(layerTpl.values).toContain("이 문서에 레이어가 없습니다.");
    expect(attTpl.values).toContain("이 문서에 첨부된 파일이 없습니다.");
  });

  it("#607 includes target-height font sizing and white-space:pre in text-layer spans", () => {
    const content: PageTextContent = {
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      fullText: "HELLO",
      spans: [
        {
          text: "HELLO",
          fontSize: 1,
          rect: { left: 0.1, top: 0.1, width: 0.3, height: 0.025 }, // 20pt tall
        },
      ],
    };
    const tpl = renderTextLayer(content, 1, 0);
    expect(viewerStyles.cssText).toMatch(/\.text-layer span\s*\{[^}]*white-space:\s*pre;/);
    expect(renderedStyles(tpl)).toContainEqual(expect.objectContaining({ "font-size": "17.00px" }));
  });
});
