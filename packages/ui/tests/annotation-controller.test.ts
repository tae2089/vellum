import type { Annotation, Rotation, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  AnnotationController,
  rectFromPoints,
  toDisplayPoint,
  toDisplayRect,
  toUnrotatedPoint,
} from "../src/controllers/annotation-controller.js";

function createMockEngine() {
  const items: Annotation[] = [];
  const undoStack: Annotation[][] = [];
  const redoStack: Annotation[][] = [];
  return {
    addAnnotation: vi.fn(async (annot: Annotation) => {
      undoStack.push(structuredClone(items));
      redoStack.length = 0;
      items.push(annot);
      return annot.id;
    }),
    removeAnnotation: vi.fn(async (id: string) => {
      const idx = items.findIndex((a) => a.id === id);
      if (idx < 0) return false;
      undoStack.push(structuredClone(items));
      redoStack.length = 0;
      items.splice(idx, 1);
      return true;
    }),
    listAnnotations: vi.fn(async () => structuredClone(items)),
    undo: vi.fn(async () => {
      const prev = undoStack.pop();
      if (!prev) return false;
      redoStack.push(structuredClone(items));
      items.splice(0, items.length, ...prev);
      return true;
    }),
    redo: vi.fn(async () => {
      const next = redoStack.pop();
      if (!next) return false;
      undoStack.push(structuredClone(items));
      items.splice(0, items.length, ...next);
      return true;
    }),
    getHistoryState: vi.fn(async () => ({
      canUndo: undoStack.length > 0,
      canRedo: redoStack.length > 0,
    })),
    exportXfdf: vi.fn(async () => `<xfdf count="${items.length}"/>`),
    importXfdf: vi.fn(async () => 1),
  } as unknown as VellumEngine;
}

describe("AnnotationController coordinate transforms", () => {
  it("round-trips display and unrotated points for all rotations", () => {
    const rotations: Rotation[] = [0, 90, 180, 270];
    const point = { x: 0.25, y: 0.7 };
    for (const rotation of rotations) {
      const back = toDisplayPoint(toUnrotatedPoint(point, rotation), rotation);
      expect(back.x).toBeCloseTo(point.x);
      expect(back.y).toBeCloseTo(point.y);
    }
  });

  it("transforms rects under rotation and clamps drag rects", () => {
    const rect = toDisplayRect({ x: 0.1, y: 0.2, width: 0.3, height: 0.1 }, 90);
    expect(rect.x).toBeCloseTo(0.7);
    expect(rect.y).toBeCloseTo(0.1);
    expect(rect.width).toBeCloseTo(0.1);
    expect(rect.height).toBeCloseTo(0.3);

    const clamped = rectFromPoints({ x: -0.2, y: 0.8 }, { x: 0.5, y: 1.4 });
    expect(clamped.x).toBeCloseTo(0);
    expect(clamped.y).toBeCloseTo(0.8);
    expect(clamped.width).toBeCloseTo(0.5);
    expect(clamped.height).toBeCloseTo(0.2);
  });
});

describe("AnnotationController tools and engine sync", () => {
  it("creates note, highlight, rectangle, and ink annotations and rejects tiny drags", () => {
    const ctrl = new AnnotationController();
    ctrl.setTool("note");
    ctrl.noteText = "검토 메모";
    const note = ctrl.startDraft(0, { x: 0.4, y: 0.5 }, 0, "Note");
    expect(note?.kind).toEqual({ type: "note", contents: "검토 메모" });

    ctrl.setTool("highlight");
    expect(ctrl.startDraft(0, { x: 0.1, y: 0.1 }, 0, "Note")).toBeNull();
    ctrl.moveDraft({ x: 0.101, y: 0.101 }, 0);
    expect(ctrl.finishDraft()).toBeNull();

    ctrl.startDraft(0, { x: 0.1, y: 0.2 }, 0, "Note");
    ctrl.moveDraft({ x: 0.4, y: 0.26 }, 0);
    const hl = ctrl.finishDraft();
    expect(hl?.kind.type).toBe("highlight");

    ctrl.setTool("rectangle");
    ctrl.startDraft(1, { x: 0.2, y: 0.2 }, 180, "Note");
    ctrl.moveDraft({ x: 0.5, y: 0.4 }, 180);
    const box = ctrl.finishDraft();
    expect(box?.kind.type).toBe("rectangle");
    expect(box?.pageIndex).toBe(1);

    ctrl.setTool("ink");
    ctrl.startDraft(0, { x: 0.1, y: 0.1 }, 0, "Note");
    ctrl.moveDraft({ x: 0.2, y: 0.15 }, 0);
    ctrl.moveDraft({ x: 0.3, y: 0.22 }, 0);
    const ink = ctrl.finishDraft();
    expect(ink?.kind.type).toBe("ink");
  });

  it("syncs add, delete, undo, redo, and xfdf with engine", async () => {
    const engine = createMockEngine();
    const ctrl = new AnnotationController();
    ctrl.setTool("note");
    ctrl.noteText = "테스트";
    const note = ctrl.startDraft(0, { x: 0.5, y: 0.5 }, 0, "Note");
    expect(note).not.toBeNull();
    if (!note) return;

    await ctrl.addAnnotation(engine, note);
    expect(ctrl.annotations).toHaveLength(1);
    expect(ctrl.history).toEqual({ canUndo: true, canRedo: false });

    ctrl.setTool("select");
    ctrl.selectAnnotation(note.id);
    expect(await ctrl.removeSelected(engine)).toBe(true);
    expect(ctrl.annotations).toHaveLength(0);
    expect(ctrl.selectedId).toBeNull();

    expect(await ctrl.undo(engine)).toBe(true);
    expect(ctrl.annotations).toHaveLength(1);
    expect(await ctrl.redo(engine)).toBe(true);
    expect(ctrl.annotations).toHaveLength(0);

    expect(await ctrl.exportXfdf(engine)).toBe('<xfdf count="0"/>');
    expect(await ctrl.importXfdf(engine, "<xfdf/>")).toBe(1);
  });

  it("stages signature data URL, places rotated signature annotations, and clears on reset", () => {
    const ctrl = new AnnotationController();
    const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
    expect(ctrl.setTool("signature")).toBeUndefined();
    expect(ctrl.startDraft(0, { x: 0.5, y: 0.5 }, 0, "Note")).toBeNull();

    ctrl.setSignatureDataUrl(dataUrl);
    expect(ctrl.tool).toBe("signature");
    const sig = ctrl.startDraft(0, { x: 0.5, y: 0.8 }, 90, "Note");
    expect(sig?.kind).toEqual({ type: "signature", imageDataUrl: dataUrl });
    expect(sig?.rect.width).toBeCloseTo(0.22);
    expect(sig?.rect.height).toBeCloseTo(0.08);

    ctrl.reset();
    expect(ctrl.pendingSignatureDataUrl).toBeNull();
    expect(ctrl.tool).toBe("select");
  });

  it("marks and applies pending redaction annotations via engine", async () => {
    const engine = createMockEngine();
    (engine as unknown as Record<string, unknown>).applyRedactions = vi.fn(async () => ({
      pagesModified: 1,
      removedObjects: 2,
      appliedRegions: 1,
    }));

    const ctrl = new AnnotationController();
    ctrl.setTool("redact");
    ctrl.startDraft(0, { x: 0.1, y: 0.1 }, 0, "Note");
    ctrl.moveDraft({ x: 0.5, y: 0.2 }, 0);
    const redact = ctrl.finishDraft();
    expect(redact?.kind).toEqual({ type: "redact", overlayText: null, applied: false });
    if (!redact) return;

    await ctrl.addAnnotation(engine, redact);
    expect(ctrl.getPendingRedactions()).toHaveLength(1);

    const res = await ctrl.applyPendingRedactions(engine);
    expect(res).toEqual({ pagesModified: 1, removedObjects: 2, appliedRegions: 1 });
    expect(ctrl.getPendingRedactions()).toHaveLength(0);
    expect(ctrl.annotations).toHaveLength(0);
  });

  it("creates preset stamp and watermark annotations", async () => {
    const engine = createMockEngine();
    const ctrl = new AnnotationController();
    ctrl.setTool("stamp");
    ctrl.stampPreset = "CONFIDENTIAL";
    const stamp = ctrl.startDraft(0, { x: 0.5, y: 0.3 }, 0, "Stamp");
    expect(stamp?.kind).toEqual({ type: "stamp", label: "CONFIDENTIAL" });
    if (stamp) await ctrl.addAnnotation(engine, stamp);

    await ctrl.addWatermark(engine, 0, "DRAFT ONLY");
    expect(ctrl.annotations).toHaveLength(2);
    expect(ctrl.annotations[1]?.kind).toEqual({
      type: "watermark",
      text: "DRAFT ONLY",
      opacity: 0.18,
      rotationDeg: -35,
    });
  });
});
