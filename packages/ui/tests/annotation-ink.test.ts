import type { Annotation, Rotation } from "@vellum-sdk/core";
import type { TemplateResult } from "lit";
import { describe, expect, it, vi } from "vitest";
import {
  type AnnotationLayerProps,
  renderAnnotationLayer,
} from "../src/components/annotation-layer.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { drawAnnotationsOnCanvas } from "../src/controllers/print-annotations.js";

const point = { x: 0.25, y: 0.125 };
const end = { x: 0.75, y: 0.5 };

function ink(strokeWidth: number): Annotation {
  return {
    id: "ink-1",
    pageIndex: 0,
    rect: { ...point, width: 0.5, height: 0.375 },
    color: { r: 210, g: 25, b: 35, a: 255 },
    author: null,
    createdAt: null,
    kind: { type: "ink", strokeWidth, strokes: [[], [point], [point, end]] },
  };
}

function layer(overrides: Partial<AnnotationLayerProps>) {
  const onSelectAnnotation = vi.fn();
  const template = renderAnnotationLayer({
    pageIndex: 0,
    pageWidth: 400,
    pageHeight: 640,
    annotations: [],
    selectedId: null,
    tool: "select",
    rotation: 0,
    zoom: 1,
    draft: null,
    onSelectAnnotation,
    onPointerStart: () => undefined,
    onPointerMove: vi.fn(),
    onPointerEnd: vi.fn(),
    ...overrides,
  });
  const parts: TemplateResult[] = [];
  function visit(value: unknown) {
    if (Array.isArray(value)) return value.forEach(visit);
    if (value && typeof value === "object" && "strings" in value) {
      const template = value as TemplateResult;
      parts.push(template);
      template.values.forEach(visit);
    }
  }
  visit(template);
  const find = (tag: string) =>
    parts.filter((part) => part.strings[0].trimStart().startsWith(`<${tag}`));
  return { template, find, onSelectAnnotation };
}

function attr(part: TemplateResult, key: string) {
  const index = part.strings.findIndex((s) => s.trimEnd().endsWith(` ${key}=`));
  return part.values[index];
}

function canvas() {
  const spy = {
    lineWidth: 0,
    fillStyle: "",
    strokeStyle: "",
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
  };
  return { ctx: spy as unknown as CanvasRenderingContext2D, spy };
}

describe("ink taps and lines (#1424)", () => {
  const cases: {
    rotation: Rotation;
    zoom: number;
    stroke: number;
    diameter: number;
    width: number;
    height: number;
    x: number;
    y: number;
    x2: number;
    y2: number;
  }[] = [
    {
      rotation: 0,
      zoom: 1,
      stroke: 0.01,
      diameter: 4,
      width: 400,
      height: 640,
      x: 100,
      y: 80,
      x2: 300,
      y2: 320,
    },
    {
      rotation: 90,
      zoom: 2,
      stroke: 0.01,
      diameter: 8,
      width: 1280,
      height: 800,
      x: 1120,
      y: 200,
      x2: 640,
      y2: 600,
    },
    {
      rotation: 180,
      zoom: 0.5,
      stroke: 0.0001,
      diameter: 0.25,
      width: 200,
      height: 320,
      x: 150,
      y: 280,
      x2: 50,
      y2: 160,
    },
    {
      rotation: 270,
      zoom: 1.5,
      stroke: 2,
      diameter: 3,
      width: 960,
      height: 600,
      x: 120,
      y: 450,
      x2: 480,
      y2: 150,
    },
  ];
  it.each(cases)(
    "matches SVG and print at $rotation degrees, scale $zoom",
    async ({ rotation, zoom, stroke, diameter, width, height, x, y, x2, y2 }) => {
      const mark = ink(stroke);
      const { find, onSelectAnnotation } = layer({ rotation, zoom, annotations: [mark] });
      const [root] = find("svg");
      expect(attr(root, "viewBox")).toBe(`0 0 ${width} ${height}`);
      expect(attr(root, "data-annot-id")).toBe(mark.id);
      expect(find("circle")).toHaveLength(1);
      expect(find("polyline")).toHaveLength(1);
      const [dot] = find("circle");
      const [line] = find("polyline");
      expect(attr(dot, "cx")).toBe(x);
      expect(attr(dot, "cy")).toBe(y);
      expect(attr(dot, "r")).toBeCloseTo(diameter / 2);
      expect(attr(dot, "fill")).toBe(attr(line, "stroke"));
      expect(attr(dot, "pointer-events")).toBe("fill");
      const click = attr(dot, "@click");
      if (typeof click !== "function") throw new Error("Missing ink click handler");
      click(new Event("click"));
      expect(onSelectAnnotation).toHaveBeenCalledExactlyOnceWith(mark.id);
      expect(attr(line, "stroke-width")).toBeCloseTo(diameter);
      expect(String(attr(line, "points")).split(/[ ,]/).map(Number)).toEqual([x, y, x2, y2]);

      const { spy, ctx } = canvas();
      const result = await drawAnnotationsOnCanvas(ctx, [mark], width, height, rotation, zoom);
      expect(result).toEqual({ drawnCount: 1, skippedTypes: [] });
      expect(spy.arc).toHaveBeenCalledExactlyOnceWith(x, y, diameter / 2, 0, Math.PI * 2);
      expect(spy.fillStyle).toBe(spy.strokeStyle);
      expect(spy.fill).toHaveBeenCalledTimes(1);
      expect(spy.lineWidth).toBeCloseTo(diameter);
      expect(spy.beginPath).toHaveBeenCalledTimes(2);
      expect(spy.moveTo).toHaveBeenCalledExactlyOnceWith(x, y);
      expect(spy.lineTo).toHaveBeenCalledExactlyOnceWith(x2, y2);
      expect(spy.stroke).toHaveBeenCalledTimes(1);
    },
  );

  it("shows the same pressure-scaled dot before and after pointer release", () => {
    const controller = new AnnotationController();
    controller.setTool("ink");
    controller.startDraft(0, point, 90, "", 1);
    const preview = layer({ tool: "ink", rotation: 90, zoom: 2, draft: controller.draft });
    const mark = controller.finishDraft();
    if (!mark) throw new Error("Missing ink tap");
    const saved = layer({ rotation: 90, zoom: 2, annotations: [mark] });
    for (const { find } of [preview, saved]) {
      const [dot] = find("circle");
      expect(attr(dot, "cx")).toBe(320);
      expect(attr(dot, "cy")).toBe(100);
      expect(attr(dot, "r")).toBeCloseTo(2.88);
      expect(find("polyline")).toHaveLength(0);
    }
    expect(attr(preview.find("circle")[0], "pointer-events")).toBe("none");
  });

  it("ignores secondary-button clicks when starting ink", () => {
    const start = vi.fn();
    const { template } = layer({ tool: "ink", onPointerStart: start });
    const down = attr(template, "@pointerdown");
    if (typeof down !== "function") throw new Error("Missing pointer handler");
    down({ button: 2 });
    expect(start).not.toHaveBeenCalled();
  });
});
