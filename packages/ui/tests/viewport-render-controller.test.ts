import { describe, expect, it, vi } from "vitest";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

interface FakeCanvas {
  width: number;
  height: number;
}

function createMockRoot(pageIndices: number[], sharedCanvas?: FakeCanvas): HTMLElement {
  const slots = pageIndices.map((idx) => {
    const canvas: FakeCanvas = sharedCanvas ?? { width: 0, height: 0 };
    return {
      idx,
      canvas,
      el: {
        dataset: { page: String(idx) },
        querySelector: (sel: string) => (sel === "canvas" ? canvas : null),
      },
    };
  });
  return {
    querySelector(selector: string) {
      const match = /^\.page-slot\[data-page="(\d+)"\]$/.exec(selector);
      if (match) {
        const targetIdx = Number(match[1]);
        return slots.find((s) => s.idx === targetIdx)?.el ?? null;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
  } as unknown as HTMLElement;
}

describe("ViewportRenderController regressions", () => {
  it("#210: ignores stale renderPage completion after clearPageCache()", async () => {
    const ctrl = new ViewportRenderController();
    const canvas1: FakeCanvas = { width: 0, height: 0 };
    const canvas2: FakeCanvas = { width: 0, height: 0 };
    const firstRender = createDeferred<void>();
    const onTextLoaded = vi.fn();
    let callCount = 0;
    const engine = {
      async renderPage(_idx: number, target: FakeCanvas) {
        callCount += 1;
        if (callCount === 1) {
          await firstRender.promise;
          target.width = 750;
          target.height = 1000;
        } else {
          target.width = 600;
          target.height = 800;
        }
      },
      async getPageText() {
        return { pageIndex: 0, items: [] };
      },
      async getFormFields() {
        return [];
      },
      async getPageLinks() {
        return [];
      },
    };

    ctrl.renderPageNow(createMockRoot([0], canvas1), 0, engine as never, onTextLoaded);
    ctrl.clearPageCache();

    // Stale first render finishes after clearPageCache()
    firstRender.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(onTextLoaded).not.toHaveBeenCalled();

    // Subsequent render for new zoom must NOT be blocked by stale cache
    ctrl.renderPageNow(createMockRoot([0], canvas2), 0, engine as never, onTextLoaded);
    await new Promise((r) => setTimeout(r, 0));

    expect(canvas2.width).toBe(600);
    expect(callCount).toBe(2);
    expect(onTextLoaded).toHaveBeenCalledTimes(1);
  });

  it("#202: re-renders when single view mode reuses the same canvas element across pages", async () => {
    const ctrl = new ViewportRenderController();
    const sharedCanvas: FakeCanvas = { width: 0, height: 0 };
    const renderedPages: number[] = [];
    const engine = {
      async renderPage(idx: number, target: FakeCanvas) {
        renderedPages.push(idx);
        target.width = 100 + idx;
        target.height = 200;
      },
      async getPageText(idx: number) {
        return { pageIndex: idx, items: [] };
      },
      async getFormFields() {
        return [];
      },
      async getPageLinks() {
        return [];
      },
    };

    ctrl.renderPageNow(createMockRoot([0], sharedCanvas), 0, engine as never, () => undefined);
    await new Promise((r) => setTimeout(r, 0));

    ctrl.renderPageNow(createMockRoot([1], sharedCanvas), 1, engine as never, () => undefined);
    await new Promise((r) => setTimeout(r, 0));

    ctrl.renderPageNow(createMockRoot([0], sharedCanvas), 0, engine as never, () => undefined);
    await new Promise((r) => setTimeout(r, 0));

    expect(renderedPages).toEqual([0, 1, 0]);
    expect(sharedCanvas.width).toBe(100);
  });

  it("#186: isolates getFormFields failure so pageTexts and pageLinks still populate", async () => {
    const ctrl = new ViewportRenderController();
    const root = createMockRoot([0]);
    const onTextLoaded = vi.fn();
    const engine = {
      async renderPage(_idx: number, target: FakeCanvas) {
        target.width = 200;
        target.height = 300;
      },
      async getPageText() {
        return {
          pageIndex: 0,
          items: [{ str: "hello", left: 0.1, top: 0.1, width: 0.2, height: 0.05 }],
        };
      },
      async getFormFields() {
        throw new Error("form lookup failed");
      },
      async getPageLinks() {
        return [{ uri: "https://example.com", rect: { left: 0, top: 0, width: 0.1, height: 0.1 } }];
      },
    };

    ctrl.renderPageNow(root, 0, engine as never, onTextLoaded);
    await new Promise((r) => setTimeout(r, 0));

    expect(ctrl.pageTexts.get(0)?.items).toHaveLength(1);
    expect(ctrl.pageLinks.get(0)).toHaveLength(1);
    expect(ctrl.pageFormFields.has(0)).toBe(false);
    expect(onTextLoaded).toHaveBeenCalledTimes(1);
  });

  it("#182: protects visible canvases from eviction when max-cached-pages is exceeded", async () => {
    const ctrl = new ViewportRenderController();
    ctrl.setLimit(1);
    const c0: FakeCanvas = { width: 0, height: 0 };
    const c1: FakeCanvas = { width: 0, height: 0 };
    const root = {
      querySelector(selector: string) {
        if (selector === '.page-slot[data-page="0"]') {
          return { dataset: { page: "0" }, querySelector: () => c0 };
        }
        if (selector === '.page-slot[data-page="1"]') {
          return { dataset: { page: "1" }, querySelector: () => c1 };
        }
        return null;
      },
    } as unknown as HTMLElement;
    const engine = {
      async renderPage(_idx: number, target: FakeCanvas) {
        target.width = 300;
        target.height = 400;
      },
      async getPageText(idx: number) {
        return { pageIndex: idx, items: [] };
      },
      async getFormFields() {
        return [];
      },
      async getPageLinks() {
        return [];
      },
    };

    ctrl.renderPageNow(root, 0, engine as never, () => undefined);
    ctrl.renderPageNow(root, 1, engine as never, () => undefined);
    await new Promise((r) => setTimeout(r, 0));

    expect(c0.width).toBe(300);
    expect(c1.width).toBe(300);
  });

  it("#180: ignores stale document A text response after reset() when B renders", async () => {
    const ctrl = new ViewportRenderController();
    const root = createMockRoot([0]);
    const textA = createDeferred<{ pageIndex: number; items: Array<{ str: string }> }>();
    let doc = "A";
    const engine = {
      async renderPage(_idx: number, target: FakeCanvas) {
        target.width = 200;
        target.height = 300;
      },
      async getPageText() {
        if (doc === "A") return textA.promise;
        return { pageIndex: 0, items: [{ str: "Doc B" }] };
      },
      async getFormFields() {
        return [];
      },
      async getPageLinks() {
        return [];
      },
    };

    ctrl.renderPageNow(root, 0, engine as never, () => undefined);
    await new Promise((r) => setTimeout(r, 0));

    ctrl.reset();
    doc = "B";
    ctrl.renderPageNow(root, 0, engine as never, () => undefined);
    await new Promise((r) => setTimeout(r, 0));

    textA.resolve({ pageIndex: 0, items: [{ str: "Doc A" }] });
    await new Promise((r) => setTimeout(r, 0));

    expect(ctrl.pageTexts.get(0)?.items[0]?.str).toBe("Doc B");
  });
});
