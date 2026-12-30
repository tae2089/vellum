import { describe, expect, it, vi } from "vitest";
import { VellumToolsHubElement } from "../src/components/tools-hub-panel.js";
import { TouchGestureController } from "../src/controllers/touch-gesture-controller.js";
import { scaleScrollForZoomAnchor } from "../src/controllers/viewport-dom.js";
import { ViewportRenderController } from "../src/controllers/viewport-render-controller.js";

describe("Batch 7 UI regressions (#405, #406, #407, #422)", () => {
  it("#405 renders visible slots intersecting the viewport and tracks inflight canvas identity", async () => {
    const controller = new ViewportRenderController();
    const renderCalls: Array<{ page: number; canvas: HTMLCanvasElement }> = [];
    const canvasA = { width: 0, height: 0 } as HTMLCanvasElement;
    const canvasB = { width: 0, height: 0 } as HTMLCanvasElement;

    const slot0 = {
      dataset: { page: "98" },
      getBoundingClientRect: () => ({ top: 0, bottom: 500, left: 0, right: 600 }),
      querySelector: () => canvasA,
    };
    const slot1 = {
      dataset: { page: "99" },
      getBoundingClientRect: () => ({ top: 520, bottom: 1020, left: 0, right: 600 }),
      querySelector: () => canvasB,
    };
    const slotFar = {
      dataset: { page: "120" },
      getBoundingClientRect: () => ({ top: 5000, bottom: 5500, left: 0, right: 600 }),
      querySelector: () => ({ width: 0, height: 0 }) as HTMLCanvasElement,
    };
    const viewport = {
      getBoundingClientRect: () => ({ top: 0, bottom: 800, left: 0, right: 900, height: 800 }),
    };
    const root = {
      querySelector: (sel: string) => (sel === ".viewport" ? viewport : null),
      querySelectorAll: (sel: string) => (sel === ".page-slot" ? [slot0, slot1, slotFar] : []),
    } as unknown as HTMLElement;

    const engine = {
      renderPage: vi.fn(async (idx: number, canvas: HTMLCanvasElement) => {
        renderCalls.push({ page: idx, canvas });
        canvas.width = 600;
        canvas.height = 800;
      }),
      getPageText: vi.fn(async () => ({ items: [] })),
      getFormFields: vi.fn(async () => []),
      getPageLinks: vi.fn(async () => []),
    };

    controller.renderVisibleSlots(root, engine as never, () => {});
    await new Promise((r) => setTimeout(r, 10));

    expect(renderCalls.map((c) => c.page)).toEqual([98, 99]);
    expect(renderCalls[0]?.canvas).toBe(canvasA);
    expect(renderCalls[1]?.canvas).toBe(canvasB);
  });

  it("#406 suppresses thumb scroll feedback loop right after syncThumbListToPage", () => {
    const controller = new ViewportRenderController();
    controller.thumbCenterPage = 5;
    const scrolledTo: number[] = [];
    const sidebarContent = Object.assign(new EventTarget(), {
      clientHeight: 600,
      querySelector: () => null,
      style: { getPropertyValue: () => "", setProperty: vi.fn() },
    });
    Object.defineProperty(sidebarContent, "scrollTop", {
      get: () => scrolledTo.at(-1) ?? 0,
      set: (value: number) => scrolledTo.push(value),
    });
    const root = {
      querySelector: (sel: string) => (sel === ".sidebar-content" ? sidebarContent : null),
      querySelectorAll: () => [],
    } as unknown as HTMLElement;

    const pages = Array.from({ length: 300 }, (_, pageIndex) => ({
      pageIndex,
      width: 600,
      height: 800,
      rotation: 0 as const,
    }));
    const doc = {
      title: "Thumb scroll guard",
      mimeType: "application/pdf",
      pages,
      pageCount: pages.length,
      outline: [],
    };
    vi.stubGlobal("getComputedStyle", () => ({ paddingTop: "12px", rowGap: "10px" }));
    try {
      controller.syncThumbListToPage(root, doc, {} as never, 0, 150);
      expect(controller.thumbCenterPage).toBeNull();
      expect(scrolledTo).toHaveLength(1);
      expect(scrolledTo[0]).toBeGreaterThan(20_000);
      expect(controller.setThumbScroll(sidebarContent as unknown as HTMLElement, doc, 0)).toBe(
        false,
      );
    } finally {
      controller.disconnect();
      vi.unstubAllGlobals();
    }
  });

  it("#407 exposes layer/attachment/status properties on VellumToolsHubElement", () => {
    const hub = new VellumToolsHubElement();
    hub.layers = [{ id: "ocg-1", name: "Watermark", visible: true, objNum: 12 }];
    hub.attachments = [
      {
        id: "att-1",
        fileName: "spec.txt",
        mimeType: "text/plain",
        sizeBytes: 5,
        data: new Uint8Array([1, 2, 3, 4, 5]),
      },
    ];
    hub.encryptStatus = "Encrypted PDF saved.";
    hub.signerConfigured = false;

    expect(hub.getVisibleTabs()).toEqual([
      "layers",
      "attachments",
      "measurements",
      "diff",
      "security",
    ]);
    expect(hub.layers[0]?.name).toBe("Watermark");
    expect(hub.attachments[0]?.fileName).toBe("spec.txt");
    expect(hub.encryptStatus).toBe("Encrypted PDF saved.");
  });

  it("#422 scales scroll offsets proportionally around the focal zoom anchor and passes pinch midpoint", () => {
    const viewport = {
      scrollTop: 2460,
      scrollLeft: 0,
      clientWidth: 1000,
      clientHeight: 800,
    } as HTMLElement;
    // Zooming 1.0 -> 2.0 centered vertically at y=400: (2460+400)*2 - 400 = 5320
    scaleScrollForZoomAnchor(viewport, 1, 2, 2460, 0);
    expect(viewport.scrollTop).toBe(5320);

    // Pinch midpoint anchor test
    const listeners = new Map<string, EventListener>();
    const mockVp = {
      addEventListener: (name: string, fn: EventListener) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }),
    } as unknown as HTMLElement;

    const gesture = new TouchGestureController();
    let zoom = 1;
    let receivedAnchor: { x: number; y: number } | undefined;
    gesture.attach(
      mockVp,
      () => zoom,
      (next, anchor) => {
        zoom = next;
        receivedAnchor = anchor;
      },
    );

    listeners.get("touchstart")?.({
      touches: [
        { clientX: 300, clientY: 200 },
        { clientX: 400, clientY: 200 },
      ],
    } as unknown as TouchEvent);
    listeners.get("touchmove")?.({
      preventDefault: () => {},
      touches: [
        { clientX: 250, clientY: 250 },
        { clientX: 450, clientY: 250 },
      ],
    } as unknown as TouchEvent);

    expect(zoom).toBe(2);
    expect(receivedAnchor).toEqual({ x: 250, y: 200 });
  });
});
