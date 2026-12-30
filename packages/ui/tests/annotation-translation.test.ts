import type { Annotation, AnnotationKind, AnnotationRect, Rotation } from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { toDisplayRect } from "../src/controllers/annotation-geometry.js";
import { translateAnnotation } from "../src/controllers/annotation-translation.js";

const base = { x: 0.375, y: 0.375, width: 0.25, height: 0.125 };
const delta = { x: 0.125, y: -0.0625 };

function mark(kind: AnnotationKind, rect: AnnotationRect = base): Annotation {
  return {
    id: "mark-1",
    pageIndex: 3,
    rect,
    color: { r: 43, g: 80, b: 155, a: 190 },
    author: "Reviewer",
    createdAt: "2025-05-15T10:00:00Z",
    inReplyTo: null,
    status: "accepted",
    kind,
  };
}

function expectMove(
  source: Annotation,
  movement: typeof delta,
  rotation: Rotation,
  x: number,
  y: number,
  kind: AnnotationKind = source.kind,
) {
  const original = structuredClone(source);
  const result = translateAnnotation(source, movement, rotation);
  expect(result).not.toBe(source);
  expect(result).toEqual({ ...original, rect: { ...original.rect, x, y }, kind });
  expect(source).toEqual(original);
  return result;
}

describe("normalized annotation movement (#1269)", () => {
  it.each([
    [0, 0.5, 0.3125],
    [90, 0.3125, 0.25],
    [180, 0.25, 0.4375],
    [270, 0.4375, 0.5],
  ] as const)("maps the same display drag to page coordinates at %i degrees", (rotation, x, y) => {
    const source = mark({ type: "note", contents: "Review" });
    const result = expectMove(source, delta, rotation, x, y);
    const before = toDisplayRect(source.rect, rotation);
    expect(toDisplayRect(result.rect, rotation)).toEqual({
      ...before,
      x: before.x + delta.x,
      y: before.y + delta.y,
    });
  });

  it.each<AnnotationKind>([
    { type: "rectangle", fill: { r: 12, g: 35, b: 42, a: 100 }, strokeWidth: 0.007 },
    { type: "cloud", strokeWidth: 1.5 },
    { type: "freeText", text: "검토", fontSize: 16 },
    { type: "note", contents: "Review" },
    { type: "redact", overlayText: null, applied: false },
    { type: "stamp", label: "APPROVED", imageDataUrl: null },
    { type: "signature", imageDataUrl: null },
  ])("clamps the full $type rectangle without changing its appearance or metadata", (kind) => {
    expectMove(mark(kind), { x: -0.75, y: 0.75 }, 0, 0, 0.875);
  });

  it.each(["highlight", "underline", "strikeOut"] as const)(
    "moves every %s quad by the same offset limited by its outermost edges",
    (type) => {
      const quads = [
        { ...base, x: 0.125, y: 0.25 },
        { ...base, x: 0.625, y: 0.75 },
      ];
      expectMove(mark({ type, quads }), { x: -0.5, y: 0.75 }, 0, 0.25, 0.5, {
        type,
        quads: [
          { ...base, x: 0, y: 0.375 },
          { ...base, x: 0.5, y: 0.875 },
        ],
      });
    },
  );

  it("retains every stroke and clamps the first using the second stroke's limits", () => {
    const ink = mark({
      type: "ink",
      strokeWidth: 0.006,
      strokes: [
        [
          { x: 0.125, y: 0.75 },
          { x: 0.375, y: 0.5 },
        ],
        [
          { x: 0.875, y: 0.625 },
          { x: 0.5, y: 0.125 },
        ],
      ],
    });
    expectMove(ink, { x: 0.5, y: -0.5 }, 0, 0.5, 0.25, {
      type: "ink",
      strokeWidth: 0.006,
      strokes: [
        [
          { x: 0.25, y: 0.625 },
          { x: 0.5, y: 0.375 },
        ],
        [
          { x: 1, y: 0.5 },
          { x: 0.625, y: 0 },
        ],
      ],
    });
  });

  it("clamps both axes of a rotated open polygon without closing or stretching it", () => {
    const polygon = mark({
      type: "polygon",
      strokeWidth: 2,
      closed: false,
      vertices: [
        { x: 0.125, y: 0.375 },
        { x: 0.5, y: 0.875 },
        { x: 0.875, y: 0.625 },
      ],
    });
    expectMove(polygon, { x: -0.5, y: 0.25 }, 90, 0.5, 0.5, {
      type: "polygon",
      strokeWidth: 2,
      closed: false,
      vertices: [
        { x: 0.25, y: 0.5 },
        { x: 0.625, y: 1 },
        { x: 1, y: 0.75 },
      ],
    });
  });

  it("keeps the leader anchor and knee connected to the callout", () => {
    const callout = mark({
      type: "callout",
      text: "Note",
      anchor: { x: 0.0625, y: 0.375 },
      knee: { x: 0.25, y: 0.9375 },
    });
    expectMove(callout, { x: -0.5, y: 0.5 }, 0, 0.3125, 0.4375, {
      type: "callout",
      text: "Note",
      anchor: { x: 0, y: 0.4375 },
      knee: { x: 0.1875, y: 1 },
    });
  });

  it("uses both arrow endpoints even when they extend beyond the stored rectangle", () => {
    const arrow = mark({
      type: "arrow",
      strokeWidth: 2,
      start: { x: 0.875, y: 0.75 },
      end: { x: 0.375, y: 0.125 },
    });
    expectMove(arrow, { x: 0.75, y: -0.5 }, 0, 0.5, 0.25, {
      type: "arrow",
      strokeWidth: 2,
      start: { x: 1, y: 0.625 },
      end: { x: 0.5, y: 0 },
    });
  });

  it("allows sliding along an edge and returns the same instance for a blocked drag", () => {
    const source = mark({ type: "highlight", quads: [] }, { ...base, x: 0.75 });
    expectMove(source, delta, 0, 0.75, 0.3125);
    expect(translateAnnotation(source, { x: 0.25, y: 0 }, 0)).toBe(source);
  });

  it("does not add a floating-point correction to history on repeated movement at the edge", () => {
    const source = mark({ type: "note", contents: "Review" }, { ...base, x: 0.2, width: 0.1 });
    const right = { x: 1, y: 0 };
    const edge = translateAnnotation(source, right, 0);
    expect(edge.rect.x).toBeCloseTo(0.9);
    expect(translateAnnotation(edge, right, 0)).toBe(edge);
  });

  it("leaves replies, applied redactions and watermarks in place", () => {
    const reply = { ...mark({ type: "note", contents: "Reply" }), inReplyTo: "parent-2" };
    const applied = mark({ type: "redact", applied: true, overlayText: null });
    const watermark = mark({ type: "watermark", opacity: 0.3, rotationDeg: 30, text: "Test" });
    for (const source of [reply, applied, watermark]) {
      expect(translateAnnotation(source, delta, 90)).toBe(source);
    }
  });

  it("does not create edits for invalid movement or unusable geometry", () => {
    const kind = { type: "note", contents: "Note" } as const;
    const source = mark(kind);
    for (const movement of [
      { x: 0, y: 0 },
      { x: Number.NaN, y: 1 },
      { x: 1, y: Infinity },
    ]) {
      expect(translateAnnotation(source, movement, 270)).toBe(source);
    }
    expect(translateAnnotation(source, delta, 45 as Rotation)).toBe(source);
    const invalid = [
      mark(kind, { ...base, width: -0.125 }),
      mark(kind, { ...base, height: 1.5 }),
      mark(kind, { ...base, x: -0.125 }),
      mark({ type: "underline", quads: [{ ...base, width: Number.NaN }] }),
      mark({ type: "ink", strokeWidth: 2, strokes: [[{ x: Infinity, y: 0 }]] }),
    ];
    for (const item of invalid) expect(translateAnnotation(item, delta, 0)).toBe(item);
  });
});
