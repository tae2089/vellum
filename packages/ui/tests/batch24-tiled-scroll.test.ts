import type { DocumentInfo, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";

describe("Batch 24 — High-zoom tiled scroll re-render (#634)", () => {
  const origIO = globalThis.IntersectionObserver;
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;

  afterEach(() => {
    globalThis.IntersectionObserver = origIO;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCaf;
    vi.restoreAllMocks();
  });

  it("#634 re-invokes renderPageTiles when scrolling inside a zoomed-in page", async () => {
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
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
      }),
      addEventListener: (name: string, fn: EventListener) => {
        const list = listeners.get(name) ?? [];
        list.push(fn);
        listeners.set(name, list);
      },
      removeEventListener: (name: string, fn: EventListener) => {
        const list = listeners.get(name) ?? [];
        listeners.set(
          name,
          list.filter((item) => item !== fn),
        );
      },
    } as unknown as HTMLElement;

    const canvas = { width: 1785, height: 2526 } as HTMLCanvasElement;
    const slot = {
      dataset: { page: "0" },
      closest: (sel: string) => (sel === ".viewport" ? viewport : null),
      querySelector: (sel: string) => (sel === "canvas" ? canvas : null),
      getBoundingClientRect: () => ({
        left: 0,
        top: slotTop,
        right: 1785,
        bottom: slotTop + 2526,
        width: 1785,
        height: 2526,
      }),
    } as unknown as HTMLElement;

    const root = {
      querySelector: (sel: string) => {
        if (sel === ".viewport") return viewport;
        if (sel === '.page-slot[data-page="0"]') return slot;
        return null;
      },
      querySelectorAll: (sel: string) => (sel === ".page-slot" ? [slot] : []),
    } as unknown as HTMLElement;

    const renderPageTiles = vi.fn(async () => 4);
    const engine = {
      getState: () => ({ zoom: 3 }),
      renderPage: vi.fn(async () => undefined),
      renderPageTiles,
      getPageText: vi.fn(async () => ({ pageIndex: 0, spans: [] })),
      getFormFields: vi.fn(async () => []),
      getPageLinks: vi.fn(async () => []),
    } as unknown as VellumEngine;

    const doc: DocumentInfo = {
      title: "tall",
      mimeType: "application/pdf",
      pageCount: 1,
      pages: [{ pageIndex: 0, width: 595, height: 842, rotation: 0 }],
      outline: [],
    };

    const controller = new ViewportRenderController();
    controller.setupObserver(root, doc, engine, () => undefined);
    await Promise.resolve();
    await Promise.resolve();

    expect(renderPageTiles).toHaveBeenCalledTimes(1);
    expect(renderPageTiles.mock.calls[0]?.[2]).toMatchObject({ scrollTop: 0 });

    // Scrolling to the same bounds should reuse the cached page without re-rendering
    controller.renderVisibleSlots(root, engine, () => undefined);
    await Promise.resolve();
    expect(renderPageTiles).toHaveBeenCalledTimes(1);

    // Scrolling inside page 0 changes slot viewport bounds and must re-invoke renderPageTiles
    slotTop = -1750;
    for (const fn of listeners.get("scroll") ?? []) {
      fn(new Event("scroll"));
    }
    await Promise.resolve();
    await Promise.resolve();

    expect(renderPageTiles).toHaveBeenCalledTimes(2);
    expect(renderPageTiles.mock.calls[1]?.[2]).toMatchObject({ scrollTop: 1750 });
    controller.disconnect();
  });
});
