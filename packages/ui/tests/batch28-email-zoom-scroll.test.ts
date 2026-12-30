import type { DocumentInfo, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";

describe("Batch 28 — Non-tiled adapter (email) scroll reuse at high zoom (#663)", () => {
  const origIO = globalThis.IntersectionObserver;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  afterEach(() => {
    globalThis.IntersectionObserver = origIO;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    vi.restoreAllMocks();
  });

  it("#663 does not re-render full-page email canvas when scrolling inside a page at 300% zoom", async () => {
    globalThis.IntersectionObserver = class MockIO {
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

    let slotTop = 0;
    const listeners = new Map<string, EventListener[]>();
    const viewport = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        right: 380,
        bottom: 320,
        width: 380,
        height: 320,
      }),
      addEventListener: (name: string, fn: EventListener) => {
        const list = listeners.get(name) ?? [];
        list.push(fn);
        listeners.set(name, list);
      },
      removeEventListener: () => {},
    } as unknown as HTMLElement;

    const canvas = { width: 1140, height: 1800 } as HTMLCanvasElement;
    const slot = {
      dataset: { page: "0" },
      closest: (sel: string) => (sel === ".viewport" ? viewport : null),
      querySelector: (sel: string) => (sel === "canvas" ? canvas : null),
      getBoundingClientRect: () => ({
        left: 0,
        top: slotTop,
        right: 1140,
        bottom: slotTop + 1800,
        width: 1140,
        height: 1800,
      }),
    } as unknown as HTMLElement;

    const root = {
      querySelector: (sel: string) => (sel === ".viewport" ? viewport : slot),
      querySelectorAll: (sel: string) => (sel === ".page-slot" ? [slot] : []),
    } as unknown as HTMLElement;

    const renderPage = vi.fn(async () => undefined);
    const engine = {
      getState: () => ({ zoom: 3 }),
      supportsTiledRendering: () => false,
      renderPage,
      renderPageTiles: vi.fn(async () => 0),
      getPageText: vi.fn(async () => ({ pageIndex: 0, spans: [] })),
      getFormFields: vi.fn(async () => []),
      getPageLinks: vi.fn(async () => []),
    } as unknown as VellumEngine;

    const doc: DocumentInfo = {
      title: "sample.eml",
      mimeType: "message/rfc822",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 380, height: 600, rotation: 0 }],
      outline: [],
    };

    const controller = new ViewportRenderController();
    controller.setupObserver(root, doc, engine, () => undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(renderPage).toHaveBeenCalledTimes(1);

    for (const nextTop of [-60, -120, -180, -240]) {
      slotTop = nextTop;
      for (const fn of listeners.get("scroll") ?? []) {
        fn(new Event("scroll"));
      }
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(renderPage).toHaveBeenCalledTimes(1);
    controller.disconnect();
  });
});
