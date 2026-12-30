import type { DocumentInfo, Rotation, VellumEngine } from "@vellum-sdk/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";
import { thumbnailCanvasSize } from "../src/controllers/viewport-thumb-heights.js";

const clientHeight = 300;
const chrome = 54;
const gap = 10;
const paddingTop = 12;
const engine = {} as VellumEngine;

function makeDocument(heights: number[]): DocumentInfo {
  return {
    title: "Mixed page heights",
    mimeType: "application/pdf",
    pages: heights.map((height, pageIndex) => ({
      pageIndex,
      height,
      width: 1_000,
      rotation: 0,
    })),
    pageCount: heights.length,
    outline: [],
  };
}

function emptyThumbnailWindow() {
  const canvas = { getBoundingClientRect: () => ({ height: 64 }) };
  const row = {
    getBoundingClientRect: () => ({ height: 64 + chrome }),
    querySelector: () => canvas,
  };
  const sidebar = Object.assign(new EventTarget(), {
    clientHeight,
    scrollTop: 0,
    querySelector: () => row,
    style: { getPropertyValue: () => "", setProperty: vi.fn() },
  }) as unknown as HTMLElement;
  vi.stubGlobal("getComputedStyle", () => ({ rowGap: `${gap}px`, paddingTop: `${paddingTop}px` }));
  const root = {
    querySelector: (selector: string) => (selector === ".sidebar-content" ? sidebar : null),
    querySelectorAll: () => [],
  } as unknown as HTMLElement;
  return { root, sidebar };
}

describe("virtual thumbnail coordinates (#4189)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const shortFirst = [...Array<number>(64).fill(200), ...Array<number>(136).fill(2_000)];

  it.each([
    { heights: shortFirst, rotation: 0 as Rotation },
    { heights: [...shortFirst].reverse(), rotation: 0 as Rotation },
    { heights: shortFirst, rotation: 90 as Rotation },
    { heights: shortFirst.map(() => 700), rotation: 0 as Rotation },
  ])(
    "roundtrips an unmounted target through the same per-page offsets %#",
    ({ heights, rotation }) => {
      const doc = makeDocument(heights);
      const target = 101;
      const { root, sidebar } = emptyThumbnailWindow();
      const renderer = new ViewportRenderController();
      const preceding = doc.pages.slice(0, target - 1);
      const start = preceding.reduce(
        (sum, page) => sum + thumbnailCanvasSize(page, rotation).height + chrome + gap,
        paddingTop,
      );
      const targetHeight = thumbnailCanvasSize(doc.pages[target - 1], rotation).height + chrome;

      renderer.syncThumbListToPage(root, doc, engine, rotation, target);
      sidebar.dispatchEvent(new Event("scrollend"));
      expect(sidebar.scrollTop + clientHeight / 2).toBe(start + targetHeight / 2);
      expect(renderer.setThumbScroll(sidebar, doc, rotation)).toBe(true);
      expect(renderer.thumbCenterPage).toBe(target);
      renderer.disconnect();
    },
  );
});
