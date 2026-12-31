import { describe, expect, it, vi } from "vitest";
import { computeAnnotationSnap } from "../src/controllers/annotation-snap.js";
import { TouchGestureController } from "../src/controllers/touch-gesture-controller.js";

function makeViewport() {
  const listeners = new Map<string, EventListener>();
  const viewport = {
    addEventListener: (type: string, fn: EventListener) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 800, height: 600 }),
  } as unknown as HTMLElement;
  return {
    viewport,
    dispatch(type: string, init: Record<string, unknown>) {
      const fn = listeners.get(type);
      const prevented = { value: false };
      fn?.({
        ...init,
        preventDefault: () => {
          prevented.value = true;
        },
      } as unknown as Event);
      return prevented.value;
    },
  };
}

describe("TouchGestureController wheel zoom", () => {
  it("ignores plain wheel scroll without ctrlKey/metaKey", () => {
    const { viewport, dispatch } = makeViewport();
    const onZoom = vi.fn();
    const ctrl = new TouchGestureController();
    ctrl.attach(viewport, () => 1, onZoom);
    const prevented = dispatch("wheel", {
      ctrlKey: false,
      metaKey: false,
      deltaY: -100,
      deltaMode: 0,
      clientX: 300,
      clientY: 200,
    });
    expect(prevented).toBe(false);
    expect(onZoom).not.toHaveBeenCalled();
    ctrl.detach();
  });

  it("zooms in on Ctrl+wheel up with focal anchor", () => {
    const { viewport, dispatch } = makeViewport();
    const onZoom = vi.fn();
    const onPinch = vi.fn();
    const ctrl = new TouchGestureController();
    ctrl.attach(viewport, () => 1, onZoom, onPinch);
    const prevented = dispatch("wheel", {
      ctrlKey: true,
      metaKey: false,
      deltaY: -120,
      deltaMode: 0,
      clientX: 350,
      clientY: 250,
    });
    expect(prevented).toBe(true);
    expect(onPinch).toHaveBeenCalledTimes(1);
    expect(onZoom).toHaveBeenCalledTimes(1);
    const [zoom, anchor] = onZoom.mock.calls[0] ?? [];
    expect(zoom).toBeGreaterThan(1);
    expect(zoom).toBeLessThanOrEqual(4);
    expect(anchor).toEqual({ x: 250, y: 200 });
    ctrl.detach();
  });

  it("clamps zoom to [0.25, 4] on extreme deltas with metaKey", () => {
    const { viewport, dispatch } = makeViewport();
    const onZoom = vi.fn();
    const ctrl = new TouchGestureController();
    ctrl.attach(viewport, () => 3.9, onZoom);
    dispatch("wheel", {
      ctrlKey: false,
      metaKey: true,
      deltaY: -1000,
      deltaMode: 2,
      clientX: 100,
      clientY: 50,
    });
    expect(onZoom.mock.calls[0]?.[0]).toBe(4);
    ctrl.detach();
  });
});

describe("computeAnnotationSnap", () => {
  it("snaps annotation center to page center lines (0.5)", () => {
    const res = computeAnnotationSnap({ x: 0.404, y: 0.453, width: 0.2, height: 0.1 }, [], 0.01);
    expect(res.dx).toBeCloseTo(-0.004, 4);
    expect(res.dy).toBeCloseTo(-0.003, 4);
    expect(res.guides).toEqual([
      { axis: "x", pos: 0.5 },
      { axis: "y", pos: 0.5 },
    ]);
  });

  it("snaps to page margins (0.05 / 0.95) and sibling edges", () => {
    const siblings = [{ x: 0.3, y: 0.2, width: 0.2, height: 0.1 }];
    const res = computeAnnotationSnap({ x: 0.295, y: 0.054, width: 0.15, height: 0.08 }, siblings);
    expect(res.dx).toBeCloseTo(0.005, 4);
    expect(res.dy).toBeCloseTo(-0.004, 4);
    expect(res.guides).toEqual([
      { axis: "x", pos: 0.3 },
      { axis: "y", pos: 0.05 },
    ]);
  });

  it("returns zero offset and no guides outside threshold", () => {
    const res = computeAnnotationSnap({ x: 0.2, y: 0.2, width: 0.1, height: 0.1 }, [], 0.01);
    expect(res).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});
