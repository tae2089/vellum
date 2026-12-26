import type { Locator } from "@playwright/test";
import type { VellumViewerElement } from "../../packages/ui/src/viewer.js";
import type { MarkerPage } from "./page-marker-fixture.js";

type Display = "match" | "mismatch";
type PageDisplay = { page: number; display: Display };

export async function checkPageDisplay(
  viewer: Locator,
  expected: readonly MarkerPage[],
): Promise<PageDisplay[]> {
  const results = await viewer
    .evaluate(async (element, pages) => {
      const host = element as VellumViewerElement;
      const engine = host.getEngine();
      const epoch = host.getLoadEpoch();
      const doc = engine.getState().document;
      function opened() {
        const state = engine.getState();
        return (
          host.isConnected &&
          host.getLoadEpoch() === epoch &&
          !host.loadFailure &&
          state.loaded &&
          !state.loading &&
          !state.error &&
          state.document === doc &&
          doc?.pageCount === pages.length
        );
      }

      function visible(element: Element, bounds: DOMRect): boolean {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          getComputedStyle(element).visibility === "visible" &&
          x > Math.max(bounds.left, 0) &&
          x < Math.min(bounds.right, window.innerWidth) &&
          y > Math.max(bounds.top, 0) &&
          y < Math.min(bounds.bottom, window.innerHeight)
        );
      }

      function aspectMatches(canvas: HTMLCanvasElement, page: MarkerPage): boolean {
        const swapped = page.rotation === 90 || page.rotation === 270;
        const width = swapped ? page.height : page.width;
        const height = swapped ? page.width : page.height;
        // CSS sizes are rounded first, then rounded again at the device pixel ratio.
        const ratio = width / height;
        const box = canvas.getBoundingClientRect();
        return (
          Math.abs(box.width - box.height * ratio) <= 1 + ratio &&
          Math.abs(canvas.width - canvas.height * ratio) <= (1 + ratio) * (1 + devicePixelRatio)
        );
      }

      function centerMatches(canvas: HTMLCanvasElement, page: MarkerPage): boolean | null {
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas unavailable");
        const x = Math.floor(canvas.width / 2);
        const y = Math.floor(canvas.height / 2);
        const rgba = ctx.getImageData(x - 1, y - 1, 3, 3).data;
        // Resizing the backing store leaves clear pixels until the Worker paints.
        for (let i = 3; i < rgba.length; i += 4) {
          if (rgba[i] === 0) return null;
        }
        return rgba.every((value, i) =>
          i % 4 === 3 ? value === 255 : Math.abs(value - page.color[i % 4]) <= 2,
        );
      }

      function read(index: number): Display | null {
        const viewport = host.shadowRoot?.querySelector(".viewport");
        const slot = viewport?.querySelector(`.page-slot[data-page="${index}"]`);
        const canvas = slot?.querySelector<HTMLCanvasElement>(":scope > canvas");
        const spans = slot?.querySelectorAll<HTMLElement>(".text-layer > span");
        if (!viewport || !canvas || canvas.width < 3 || canvas.height < 3 || !spans?.length) {
          return null;
        }
        const bounds = viewport.getBoundingClientRect();
        if (!visible(canvas, bounds) || !Array.from(spans).every((span) => visible(span, bounds))) {
          return null;
        }
        const page = pages[index];
        const color = centerMatches(canvas, page);
        const text = Array.from(spans, (span) => span.textContent)
          .join("")
          .trim();
        if (color === null || !text) return null;
        return color && text === page.marker && aspectMatches(canvas, page) ? "match" : "mismatch";
      }

      function visit(index: number) {
        host.goToPage(index + 1);
        return new Promise<Display | null>((resolve) => {
          let frame = 0;
          let previous: Display | null = null;
          const timer = window.setTimeout(() => finish(null), 15_000);
          function finish(result: Display | null) {
            clearTimeout(timer);
            cancelAnimationFrame(frame);
            resolve(result);
          }
          function sample() {
            try {
              if (!opened()) return finish(null);
              const result = read(index);
              if (result && result === previous) return finish(result);
              previous = result;
              frame = requestAnimationFrame(sample);
            } catch {
              finish(null);
            }
          }
          frame = requestAnimationFrame(sample);
        });
      }

      if (!opened()) return null;
      const results: PageDisplay[] = [];
      for (const index of pages.keys()) {
        const display = await visit(index);
        if (!display) return null;
        results.push({ page: index + 1, display });
      }
      return results;
    }, expected)
    .catch(() => null);

  if (!results?.length || results.length !== expected.length) {
    throw new Error("Could not read every extracted page display before the deadline");
  }
  return results;
}
