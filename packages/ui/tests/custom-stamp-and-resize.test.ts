import { type Annotation, getMessages } from "@vellum-sdk/core";
import { nothing, type TemplateResult } from "lit";
import { describe, expect, it, vi } from "vitest";
import type { AnnotationLayerProps } from "../src/components/annotation-layer.js";
import { moveHandle } from "../src/components/annotation-movement.js";
import { buildCloudSvgPath, renderExtendedShape } from "../src/components/annotation-shapes.js";
import { renderToolOptions } from "../src/components/annotation-toolbar.js";
import type { AnnotationEdits } from "../src/controllers/annotation-edits.js";
import { createStampAnnotation, parseHexColor } from "../src/controllers/annotation-presets.js";
import {
  isResizableAnnotation,
  isRotatableAnnotation,
  normalizeStampAngle,
  resizeAnnotation,
  resolveResizeHandle,
  rotateAnnotation,
  rotateStampAnnotation,
} from "../src/controllers/annotation-resize.js";
import { createShapeAnnotation } from "../src/controllers/annotation-shape-presets.js";

const SAMPLE_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("custom stamps", () => {
  it("parses valid hex colors and falls back safely on invalid input", () => {
    expect(parseHexColor("#1d4ed8")).toEqual({ r: 29, g: 78, b: 216, a: 255 });
    expect(parseHexColor("bad")).toEqual({ r: 220, g: 38, b: 38, a: 255 });
  });

  it("creates custom text stamp with dynamic width and custom color", () => {
    const stamp = createStampAnnotation("s1", 0, { x: 0.5, y: 0.5 }, "APPROVED", undefined, null, {
      text: "CONFIRMED 2026",
      colorHex: "#2563eb",
      imageDataUrl: null,
    });
    expect(stamp.kind).toEqual({ type: "stamp", label: "CONFIRMED 2026" });
    expect(stamp.color).toEqual({ r: 37, g: 99, b: 235, a: 255 });
    expect(stamp.rect.width).toBeGreaterThan(0.2);
  });

  it("creates safe image stamp preserving image aspect ratio", () => {
    const stamp = createStampAnnotation("s2", 0, { x: 0.5, y: 0.5 }, "APPROVED", undefined, null, {
      text: "SEAL",
      colorHex: "#dc2626",
      imageDataUrl: SAMPLE_PNG,
      imageAspect: 2,
    });
    expect(stamp.kind).toEqual({ type: "stamp", label: "SEAL", imageDataUrl: SAMPLE_PNG });
    expect(stamp.rect.width).toBeCloseTo(0.2, 4);
    expect(stamp.rect.height).toBeCloseTo(0.1, 4);
  });

  it("rejects unsafe image data URLs and falls back to preset", () => {
    const stamp = createStampAnnotation("s3", 0, { x: 0.5, y: 0.5 }, "DRAFT", undefined, null, {
      text: "",
      colorHex: "#111111",
      imageDataUrl: "javascript:alert(1)",
    });
    expect(stamp.kind).toEqual({ type: "stamp", label: "DRAFT" });
  });
});

describe("resizeAnnotation", () => {
  const baseStamp: Annotation = {
    id: "st1",
    pageIndex: 0,
    rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
    color: { r: 22, g: 163, b: 74, a: 255 },
    author: null,
    createdAt: "2026-01-01T00:00:00Z",
    kind: { type: "stamp", label: "APPROVED" },
  };

  it("marks box annotations as resizable", () => {
    expect(isResizableAnnotation(baseStamp)).toBe(true);
    expect(isResizableAnnotation({ ...baseStamp, kind: { type: "note", contents: "hi" } })).toBe(
      false,
    );
  });

  it("resizes freely and clamps to page bounds when rotation is 0", () => {
    const grown = resizeAnnotation(baseStamp, { x: 0.1, y: 0.05 }, 0, false);
    expect(grown.rect.width).toBeCloseTo(0.3, 4);
    expect(grown.rect.height).toBeCloseTo(0.15, 4);

    const clamped = resizeAnnotation(baseStamp, { x: 5, y: 5 }, 0, false);
    expect(clamped.rect.width).toBeCloseTo(0.8, 4);
    expect(clamped.rect.height).toBeCloseTo(0.7, 4);
  });

  it("preserves aspect ratio when keepAspect=true", () => {
    const scaled = resizeAnnotation(baseStamp, { x: 0.1, y: 0.01 }, 0, true);
    expect(scaled.rect.width / scaled.rect.height).toBeCloseTo(2, 3);
  });

  it("handles 90, 180, and 270 degree rotations consistently", () => {
    for (const rot of [90, 180, 270] as const) {
      const next = resizeAnnotation(baseStamp, { x: 0.05, y: 0.04 }, rot, false);
      expect(next.rect.x).toBeGreaterThanOrEqual(0);
      expect(next.rect.y).toBeGreaterThanOrEqual(0);
      expect(next.rect.x + next.rect.width).toBeLessThanOrEqual(1.0001);
      expect(next.rect.y + next.rect.height).toBeLessThanOrEqual(1.0001);
    }
  });
});

describe("stamp rotation", () => {
  it("normalizes angles into [-180, 180] and snaps to 15° steps when requested", () => {
    expect(normalizeStampAngle(370)).toBe(10);
    expect(normalizeStampAngle(-190)).toBe(170);
    expect(normalizeStampAngle(23, true)).toBe(30);
    expect(normalizeStampAngle(-8, true)).toBe(-15);
  });

  it("rotates stamp annotations and carries custom rotationDeg from creation", () => {
    const created = createStampAnnotation(
      "sr1",
      0,
      { x: 0.5, y: 0.5 },
      "APPROVED",
      undefined,
      null,
      {
        text: "URGENT",
        colorHex: "#dc2626",
        imageDataUrl: null,
        rotationDeg: -20,
      },
    );
    expect(created.kind.type === "stamp" && created.kind.rotationDeg).toBe(-20);
    const rotated = rotateStampAnnotation(created, 45);
    expect(rotated.kind.type === "stamp" && rotated.kind.rotationDeg).toBe(45);
  });
});

describe("cloud SVG path and shape resize/rotate", () => {
  it("builds a closed scalloped SVG path for clouds", () => {
    const path = buildCloudSvgPath(10, 20, 40, 20);
    expect(path.startsWith("M10.00,20.00 ")).toBe(true);
    expect(path).toContain("Q");
    expect(path.endsWith("Z")).toBe(true);
  });

  it("resizes polygon vertices and arrow endpoints linearly", () => {
    const poly: Annotation = {
      id: "p1",
      pageIndex: 0,
      rect: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      color: { r: 220, g: 38, b: 38, a: 255 },
      author: null,
      createdAt: "2026-01-01T00:00:00Z",
      kind: {
        type: "polygon",
        strokeWidth: 0.004,
        vertices: [
          { x: 0.3, y: 0.2 },
          { x: 0.4, y: 0.4 },
          { x: 0.2, y: 0.4 },
        ],
      },
    };
    const grownPoly = resizeAnnotation(poly, { x: 0.2, y: 0.2 }, 0, false);
    expect(grownPoly.rect.width).toBeCloseTo(0.4, 4);
    expect(grownPoly.kind.type === "polygon" && grownPoly.kind.vertices[0]?.x).toBeCloseTo(0.4, 4);

    const arrow: Annotation = {
      ...poly,
      id: "a1",
      kind: {
        type: "arrow",
        strokeWidth: 0.004,
        start: { x: 0.2, y: 0.2 },
        end: { x: 0.4, y: 0.4 },
      },
    };
    const grownArrow = resizeAnnotation(arrow, { x: 0.2, y: 0.2 }, 0, false);
    expect(grownArrow.kind.type === "arrow" && grownArrow.kind.end.x).toBeCloseTo(0.6, 4);
  });

  it("rotates polygons, arrows, and converts rotated rectangles to 4-vertex polygons", () => {
    const rect: Annotation = {
      id: "r1",
      pageIndex: 0,
      rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
      color: { r: 220, g: 38, b: 38, a: 255 },
      author: null,
      createdAt: "2026-01-01T00:00:00Z",
      kind: { type: "rectangle", strokeWidth: 0.004, fill: null },
    };
    expect(isRotatableAnnotation(rect)).toBe(true);
    const rotatedRect = rotateAnnotation(rect, 90, 90);
    expect(rotatedRect.kind.type).toBe("polygon");
    if (rotatedRect.kind.type === "polygon") expect(rotatedRect.kind.vertices).toHaveLength(4);
    expect(rotatedRect.rect.height).toBeCloseTo(0.2, 3);
  });
});

describe("stamp image frame and rotation input", () => {
  it("adds annot-stamp-image class only when stamp has a safe imageDataUrl", () => {
    const base: Annotation = {
      id: "si1",
      pageIndex: 0,
      rect: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
      color: { r: 37, g: 99, b: 235, a: 255 },
      author: null,
      createdAt: "2026-01-01T00:00:00Z",
      kind: { type: "stamp", label: "SEAL", imageDataUrl: SAMPLE_PNG },
    };
    const imgTpl = renderExtendedShape(base, "", 0, () => {}) as TemplateResult;
    expect(imgTpl).not.toBe(nothing);
    expect(imgTpl.values).toContain("annot-stamp-image");

    const textTpl = renderExtendedShape(
      { ...base, kind: { type: "stamp", label: "APPROVED" } },
      "",
      0,
      () => {},
    ) as TemplateResult;
    expect(textTpl).not.toBe(nothing);
    expect(textTpl.values).not.toContain("annot-stamp-image");
  });

  it("commits valid stamp rotation on input and ignores incomplete values until change", () => {
    const onCustomStampChange = vi.fn();
    const tpl = renderToolOptions({
      tool: "stamp",
      noteText: "",
      stampPreset: "APPROVED",
      customStamp: { text: "", colorHex: "#2563eb", imageDataUrl: null, rotationDeg: -6 },
      annotationsSupported: true,
      messages: getMessages("en").ui,
      onStampPresetChange: () => {},
      onCustomStampChange,
      onNoteTextChange: () => {},
    }) as TemplateResult;

    const rotMarker = tpl.strings.findIndex((s) => s.includes("data-stamp-rotation"));
    expect(rotMarker).toBeGreaterThanOrEqual(0);
    const inputIdx = tpl.strings.findIndex((s, i) => i >= rotMarker && s.includes("@input="));
    const changeIdx = tpl.strings.findIndex((s, i) => i >= rotMarker && s.includes("@change="));
    expect(inputIdx).toBeGreaterThanOrEqual(0);
    expect(changeIdx).toBeGreaterThanOrEqual(0);

    const onInput = tpl.values[inputIdx] as (e: Event) => void;
    const onChange = tpl.values[changeIdx] as (e: Event) => void;

    onInput({ target: { value: "10" } } as unknown as Event);
    expect(onCustomStampChange).toHaveBeenCalledWith({ rotationDeg: 10 });

    onCustomStampChange.mockClear();
    onInput({ target: { value: "-" } } as unknown as Event);
    onInput({ target: { value: "" } } as unknown as Event);
    expect(onCustomStampChange).not.toHaveBeenCalled();

    onInput({ target: { value: "250" } } as unknown as Event);
    expect(onCustomStampChange).toHaveBeenCalledWith({ rotationDeg: 180 });

    onCustomStampChange.mockClear();
    onChange({ target: { value: "" } } as unknown as Event);
    expect(onCustomStampChange).toHaveBeenCalledWith({ rotationDeg: 0 });
  });
});

describe("rotated handle attachment and shape move handle hiding", () => {
  const mkBase = (
    kind: Annotation["kind"],
    rect = { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
  ): Annotation => ({
    id: "h1",
    pageIndex: 0,
    rect,
    color: { r: 37, g: 99, b: 235, a: 255 },
    author: null,
    createdAt: "2026-01-01T00:00:00Z",
    kind,
  });

  function collectText(value: unknown): string {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return "";
    if (Array.isArray(value)) return value.map(collectText).join("");
    const tpl = value as Partial<TemplateResult>;
    if (Array.isArray(tpl.strings) && Array.isArray(tpl.values)) {
      return tpl.strings.join("") + tpl.values.map(collectText).join("");
    }
    return Object.values(value).map(collectText).join("");
  }

  function makeLayerProps(mark: Annotation): AnnotationLayerProps {
    return {
      pageIndex: 0,
      pageWidth: 600,
      pageHeight: 800,
      annotations: [mark],
      selectedId: mark.id,
      tool: "select",
      rotation: 0,
      zoom: 1,
      draft: null,
      messages: getMessages("en").ui,
      onSelectAnnotation: () => {},
      onPointerStart: () => undefined,
      onPointerMove: () => {},
      onPointerEnd: () => {},
      edits: {
        selected: () => mark,
        movable: () => true,
        editable: () => false,
        deletable: () => true,
        move: () => Promise.resolve(true),
        resize: () => Promise.resolve(true),
        rotate: () => Promise.resolve(true),
      } as unknown as AnnotationEdits,
    };
  }

  it("attaches stamp resize handle to the rotated corner with matching cursor", () => {
    const stamp90 = mkBase({ type: "stamp", label: "OK", rotationDeg: 90 });
    const h = resolveResizeHandle(stamp90, 0, 600, 600);
    // center (0.3, 0.35), half (0.1, 0.05) rotated +90° => (-0.05, 0.1)
    expect(h.x).toBeCloseTo(0.25, 3);
    expect(h.y).toBeCloseTo(0.45, 3);
    expect(h.cursor).toBe("nesw-resize");
    expect(h.anchor).toEqual({ x: -1, y: 1 });
  });

  it("attaches resize handle to polygon vertices, diamond right tip, and arrow end", () => {
    const rect = mkBase(
      { type: "rectangle", strokeWidth: 0.004, fill: null },
      { x: 0.4, y: 0.4, width: 0.2, height: 0.2 },
    );
    const rot45 = rotateAnnotation(rect, 45, 45);
    const hRect = resolveResizeHandle(rot45, 0, 600, 600);
    if (rot45.kind.type !== "polygon") throw new Error("expected polygon");
    expect(hRect.x).toBeCloseTo(rot45.kind.vertices[2]?.x ?? -1, 4);
    expect(hRect.y).toBeCloseTo(rot45.kind.vertices[2]?.y ?? -1, 4);
    expect(hRect.cursor).toBe("ns-resize");

    const tri = createShapeAnnotation(
      "t1",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.4, y: 0.4 },
      { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      "triangle",
      { r: 0, g: 0, b: 0, a: 255 },
    );
    const hTri = resolveResizeHandle(tri, 0, 600, 600);
    if (tri.kind.type !== "polygon") throw new Error("expected polygon");
    expect(hTri.x).toBeCloseTo(tri.kind.vertices[1]?.x ?? -1, 4);
    expect(hTri.y).toBeCloseTo(tri.kind.vertices[1]?.y ?? -1, 4);

    const diamond = createShapeAnnotation(
      "d1",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.4, y: 0.4 },
      { x: 0.2, y: 0.2, width: 0.2, height: 0.2 },
      "diamond",
      { r: 0, g: 0, b: 0, a: 255 },
    );
    const hDiamond = resolveResizeHandle(diamond, 0, 600, 600);
    if (diamond.kind.type !== "polygon") throw new Error("expected polygon");
    expect(hDiamond.x).toBeCloseTo(0.4, 4);
    expect(hDiamond.y).toBeCloseTo(0.3, 4);
    expect(hDiamond.cursor).toBe("ew-resize");

    const arrow = createShapeAnnotation(
      "a1",
      0,
      { x: 0.2, y: 0.2 },
      { x: 0.5, y: 0.2 },
      { x: 0.2, y: 0.2, width: 0.3, height: 0.01 },
      "arrow",
      { r: 0, g: 0, b: 0, a: 255 },
    );
    const hArrow = resolveResizeHandle(arrow, 0, 600, 600);
    expect(hArrow.x).toBeCloseTo(0.5, 4);
    expect(hArrow.y).toBeCloseTo(0.2, 4);
  });

  it("anchors right edge when resizing with negative x anchor", () => {
    const base = mkBase({ type: "rectangle", strokeWidth: 0.004, fill: null });
    const resized = resizeAnnotation(base, { x: -0.1, y: 0.05 }, 0, false, { x: -1, y: 1 });
    expect(resized.rect.x).toBeCloseTo(0.1, 4);
    expect(resized.rect.x + resized.rect.width).toBeCloseTo(0.4, 4);
    expect(resized.rect.height).toBeCloseTo(0.15, 4);
  });

  it("hides .annotation-move on stamps and shapes while keeping it on freeText and note", () => {
    for (const kind of [
      { type: "stamp", label: "OK" },
      { type: "rectangle", strokeWidth: 0.004, fill: null },
      { type: "cloud", strokeWidth: 0.004 },
      {
        type: "polygon",
        strokeWidth: 0.004,
        vertices: [
          { x: 0.2, y: 0.2 },
          { x: 0.4, y: 0.4 },
          { x: 0.2, y: 0.4 },
        ],
      },
      { type: "arrow", strokeWidth: 0.004, start: { x: 0.2, y: 0.2 }, end: { x: 0.4, y: 0.4 } },
    ] as Annotation["kind"][]) {
      const rendered = collectText(moveHandle(makeLayerProps(mkBase(kind))));
      expect(rendered).not.toContain("annotation-move");
    }

    for (const kind of [
      { type: "freeText", contents: "Hi", fontSize: 12 },
      { type: "note", contents: "Memo" },
    ] as Annotation["kind"][]) {
      const rendered = collectText(moveHandle(makeLayerProps(mkBase(kind))));
      expect(rendered).toContain("annotation-move");
    }

    const stamp90 = mkBase({ type: "stamp", label: "OK", rotationDeg: 90 });
    const renderedStamp = collectText(moveHandle(makeLayerProps(stamp90)));
    expect(renderedStamp).toContain("nesw-resize");
  });

  it("preserves pixel side lengths and 90° corners when rotating on non-square A4 pages", () => {
    const pageW = 596;
    const pageH = 843;
    const sidePx = 120;
    let mark = mkBase(
      { type: "rectangle", strokeWidth: 0.004, fill: null },
      {
        x: 0.5 - sidePx / (2 * pageW),
        y: 0.5 - sidePx / (2 * pageH),
        width: sidePx / pageW,
        height: sidePx / pageH,
      },
    );
    for (const total of [45, 90, 135]) {
      mark = rotateAnnotation(mark, total, 45, pageW, pageH);
      expect(mark.kind.type).toBe("polygon");
      if (mark.kind.type !== "polygon") return;
      const pts = mark.kind.vertices.map((v) => ({ x: v.x * pageW, y: v.y * pageH }));
      for (let i = 0; i < 4; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % 4];
        const c = pts[(i + 2) % 4];
        const e1x = b.x - a.x;
        const e1y = b.y - a.y;
        const e2x = c.x - b.x;
        const e2y = c.y - b.y;
        expect(Math.hypot(e1x, e1y)).toBeCloseTo(sidePx, 1);
        expect((e1x * e2x + e1y * e2y) / (Math.hypot(e1x, e1y) * Math.hypot(e2x, e2y))).toBeCloseTo(
          0,
          3,
        );
      }
    }
  });
});
