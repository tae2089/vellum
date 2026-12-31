import { describe, expect, it } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import {
  createShapeAnnotation,
  isValidShapeRect,
  SHAPE_PRESETS,
} from "../src/controllers/annotation-shape-presets.js";

const COLOR = { r: 220, g: 38, b: 38, a: 255 };
const RECT = { x: 0.2, y: 0.2, width: 0.3, height: 0.2 };

describe("multi-shape annotations", () => {
  it("exposes all 6 shape presets", () => {
    expect(SHAPE_PRESETS).toEqual([
      "rectangle",
      "ellipse",
      "triangle",
      "diamond",
      "arrow",
      "cloud",
    ]);
  });

  it("builds rectangle, cloud, and arrow annotations with native kinds", () => {
    const r = createShapeAnnotation(
      "r",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.4 },
      RECT,
      "rectangle",
      COLOR,
    );
    expect(r.kind.type).toBe("rectangle");
    const c = createShapeAnnotation(
      "c",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.4 },
      RECT,
      "cloud",
      COLOR,
    );
    expect(c.kind.type).toBe("cloud");
    const a = createShapeAnnotation(
      "a",
      0,
      { x: 0.2, y: 0.3 },
      { x: 0.6, y: 0.3 },
      { x: 0.2, y: 0.3, width: 0.4, height: 0 },
      "arrow",
      COLOR,
    );
    expect(a.kind).toEqual({
      type: "arrow",
      start: { x: 0.2, y: 0.3 },
      end: { x: 0.6, y: 0.3 },
      strokeWidth: 0.004,
    });
  });

  it("builds ellipse (32 vertices), triangle (3 vertices), and diamond (4 vertices) polygons", () => {
    const e = createShapeAnnotation(
      "e",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.4 },
      RECT,
      "ellipse",
      COLOR,
    );
    expect(e.kind.type).toBe("polygon");
    if (e.kind.type === "polygon") expect(e.kind.vertices).toHaveLength(32);

    const t = createShapeAnnotation(
      "t",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.4 },
      RECT,
      "triangle",
      COLOR,
    );
    expect(t.kind.type).toBe("polygon");
    if (t.kind.type === "polygon") {
      expect(t.kind.vertices).toHaveLength(3);
      expect(t.kind.vertices[0]).toEqual({ x: 0.35, y: 0.2 });
    }

    const d = createShapeAnnotation(
      "d",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.4 },
      RECT,
      "diamond",
      COLOR,
    );
    expect(d.kind.type).toBe("polygon");
    if (d.kind.type === "polygon") expect(d.kind.vertices).toHaveLength(4);
  });

  it("allows horizontal arrows in isValidShapeRect while requiring area for boxes", () => {
    expect(isValidShapeRect({ x: 0.1, y: 0.2, width: 0.2, height: 0 }, "arrow", 0.005)).toBe(true);
    expect(isValidShapeRect({ x: 0.1, y: 0.2, width: 0.2, height: 0 }, "rectangle", 0.005)).toBe(
      false,
    );
  });

  it("creates the selected shapePreset from AnnotationController drafts", () => {
    const ctrl = new AnnotationController();
    ctrl.setTool("rectangle");
    ctrl.shapePreset = "diamond";
    ctrl.startDraft(0, { x: 0.2, y: 0.2 }, 0, "");
    ctrl.moveDraft({ x: 0.5, y: 0.4 }, 0);
    const created = ctrl.finishDraft();
    expect(created?.kind.type).toBe("polygon");
    if (created?.kind.type === "polygon") expect(created.kind.vertices).toHaveLength(4);
  });
});
