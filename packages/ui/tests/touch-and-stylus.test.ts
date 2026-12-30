import { describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import {
  scaleInkStrokeWidth,
  TouchGestureController,
} from "../src/controllers/touch-gesture-controller.js";

describe("Slice 28.1 mobile touch gestures & stylus pressure (#349)", () => {
  it("scales stylus ink stroke width cleanly by pen pressure", () => {
    expect(scaleInkStrokeWidth(0.004, [])).toBe(0.004);
    const light = scaleInkStrokeWidth(0.004, [0.15, 0.2]);
    const heavy = scaleInkStrokeWidth(0.004, [0.9, 1.0]);
    expect(light).toBeLessThan(0.004);
    expect(heavy).toBeGreaterThan(0.004);
    expect(heavy).toBeLessThanOrEqual(0.004 * 2.2);
  });

  it("keeps the configured width for neutral pressure and bounds the pressure response #4102", () => {
    const base = 0.004;
    expect(scaleInkStrokeWidth(base, [0.5])).toBe(base);
    expect(scaleInkStrokeWidth(base, [0.25, 0.75])).toBe(base);
    expect(scaleInkStrokeWidth(base, [0, -1, Number.NaN, 1.1])).toBe(base);
    expect(scaleInkStrokeWidth(0.004123, [0.5])).toBe(0.004123);
    const widths = [0.001, 0.25, 0.5, 0.75, 1].map((pressure) =>
      scaleInkStrokeWidth(base, [pressure]),
    );
    expect(widths).toEqual([0.002, 0.003, 0.004, 0.0056, 0.0072]);
  });

  it("captures pen pressure during AnnotationController ink draft", () => {
    const ctrl = new AnnotationController();
    ctrl.setTool("ink");
    ctrl.startDraft(0, { x: 0.1, y: 0.1 }, 0, "note", 0.9);
    ctrl.moveDraft({ x: 0.3, y: 0.2 }, 0, 0.95);
    const annot = ctrl.finishDraft();
    expect(annot?.kind.type).toBe("ink");
    if (annot?.kind.type === "ink") {
      expect(annot.kind.strokeWidth).toBeGreaterThan(0.004);
    }
  });

  it("computes clamped pinch-to-zoom changes from two touches", () => {
    const listeners = new Map<string, (e: unknown) => void>();
    const viewport = {
      addEventListener: (name: string, fn: (e: unknown) => void) => listeners.set(name, fn),
      removeEventListener: (name: string) => listeners.delete(name),
    } as unknown as HTMLElement;
    let zoom = 1;
    const onZoom = vi.fn((z: number) => {
      zoom = z;
    });

    const controller = new TouchGestureController();
    controller.attach(viewport, () => zoom, onZoom);
    listeners.get("touchstart")?.({
      touches: [
        { clientX: 0, clientY: 0 },
        { clientX: 100, clientY: 0 },
      ],
    });
    const preventDefault = vi.fn();
    listeners.get("touchmove")?.({
      touches: [
        { clientX: 0, clientY: 0 },
        { clientX: 200, clientY: 0 },
      ],
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(onZoom).toHaveBeenCalledWith(2);
    controller.detach();
  });
});
