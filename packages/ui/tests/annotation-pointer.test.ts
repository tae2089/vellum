import {
  type Annotation,
  type AnnotationPoint,
  getMessages,
  type VellumEngine,
} from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import {
  AnnotationController,
  type AnnotationTool,
} from "../src/controllers/annotation-controller.js";
import { KEYBOARD_POINTER } from "../src/controllers/annotation-cursor.js";
import { bindDraftPointer } from "../src/controllers/annotation-pointer.js";
import { createViewerAnnotHandlers } from "../src/controllers/viewer-annot-lifecycle.js";

const start = { x: 0.125, y: 0.25 };
const end = { x: 0.625, y: 0.375 };
const outside = { x: 0.875, y: 0.875 };
const rect = { x: 0.125, y: 0.25, width: 0.5, height: 0.125 };

function setup(tool: AnnotationTool) {
  const annotations = new AnnotationController();
  annotations.setTool(tool);
  const saved: Annotation[] = [];
  const undone: Annotation[] = [];
  function transfer(from: Annotation[], to: Annotation[]) {
    const item = from.pop();
    if (!item) return false;
    to.push(item);
    return true;
  }
  const addAnnotation = vi.fn(async (item: Annotation) => {
    saved.push(item);
    undone.length = 0;
    return item.id;
  });
  const engine = {
    addAnnotation,
    listAnnotations: async () => saved.slice(),
    getHistoryState: async () => ({ canUndo: saved.length > 0, canRedo: undone.length > 0 }),
    undo: async () => transfer(saved, undone),
    redo: async () => transfer(undone, saved),
  } as unknown as VellumEngine;

  const pending: Promise<unknown>[] = [];
  const emitMutation = vi.fn((promise: Promise<unknown>) => {
    pending.push(promise);
  });
  const requestUpdate = vi.fn();
  const { handleAnnotStart, handleAnnotEnd } = createViewerAnnotHandlers({
    annotations,
    getEngine: () => engine,
    getViewerState: () => undefined,
    getLocale: () => "ko",
    emitMutation,
    requestUpdate,
  });
  const handlers = {
    onPointerStart: vi.fn(handleAnnotStart),
    onPointerMove: vi.fn((point: AnnotationPoint, pressure?: number) => {
      if (annotations.moveDraft(point, 0, pressure)) requestUpdate();
    }),
    onPointerEnd: vi.fn(handleAnnotEnd),
  };
  return {
    annotations,
    engine,
    handlers,
    emitMutation,
    addAnnotation,
    requestUpdate,
    saved,
    settle: () => Promise.all(pending),
    bind: (page: number) => bindDraftPointer(annotations, page, handlers),
  };
}

describe("annotation draft pointer ownership (#1253)", () => {
  it("commits a single ink tap only once and keeps it across undo and redo (#1424)", async () => {
    const { bind, annotations, engine, addAnnotation, settle } = setup("ink");
    const page = bind(1);
    expect(page.onPointerStart(1, start, undefined, 4)).toBe(true);
    page.onPointerEnd(false, 4);
    page.onPointerEnd(false, 4);
    page.onPointerEnd(true, 4);
    await settle();
    expect(addAnnotation).toHaveBeenCalledTimes(1);
    expect(annotations.annotations).toMatchObject([
      { pageIndex: 1, kind: { type: "ink", strokes: [[start]], strokeWidth: 0.004 } },
    ]);
    const before = structuredClone(annotations.annotations);
    expect(annotations.tool).toBe("select");
    expect(await annotations.undo(engine)).toBe(true);
    expect(annotations.annotations).toEqual([]);
    expect(await annotations.redo(engine)).toBe(true);
    expect(annotations.annotations).toEqual(before);
  });

  it("drops cancelled taps and records pressure-only motion as a single dot (#1424)", async () => {
    const { bind, annotations, addAnnotation, emitMutation, settle } = setup("ink");
    const page = bind(0);
    page.onPointerStart(0, start, 0.3, 5);
    page.onPointerEnd(true, 5);
    page.onPointerEnd(false, 5);
    expect(annotations.draft).toBeNull();
    expect(annotations.tool).toBe("ink");
    expect(addAnnotation).not.toHaveBeenCalled();
    expect(emitMutation).not.toHaveBeenCalled();
    const edge = { x: 1, y: 0 };
    page.onPointerStart(0, edge, 0.8, 6);
    page.onPointerMove(edge, 1, 6);
    page.onPointerEnd(false, 6);
    await settle();
    const [mark] = annotations.annotations;
    expect(mark.kind).toMatchObject({ type: "ink", strokes: [[edge]], strokeWidth: 0.00656 });
    expect(mark.rect.x + mark.rect.width).toBeCloseTo(1);
    expect(mark.rect.y).toBe(0);
    expect(mark.rect.height).toBeGreaterThan(0);
    expect(addAnnotation).toHaveBeenCalledTimes(1);
  });

  it.each(["highlight", "underline", "strikeOut", "rectangle", "redact"] as const)(
    "cancels a pen %s synchronously and permits a fresh gesture on the same page",
    async (tool) => {
      const { bind, annotations, handlers, addAnnotation, emitMutation, settle } = setup(tool);
      const page = bind(1);
      const pen = 7;
      expect(page.onPointerStart(1, outside, 0.3, pen)).toBe(true);
      page.onPointerMove(start, 0.6, pen);
      page.onPointerEnd(true, pen);
      expect(annotations.draft).toBeNull();
      // No Lit update or microtask between cancel and the remaining events.
      page.onPointerMove(end, 0.8, pen);
      page.onPointerEnd(false, pen);
      expect(handlers.onPointerMove).toHaveBeenCalledTimes(1);
      expect(handlers.onPointerEnd).toHaveBeenCalledTimes(1);
      expect(annotations.tool).toBe(tool);
      expect(annotations.history).toEqual({ canUndo: false, canRedo: false });
      expect(addAnnotation).not.toHaveBeenCalled();
      expect(emitMutation).not.toHaveBeenCalled();

      expect(page.onPointerStart(1, start, 0.4, pen)).toBe(true);
      // A rerender rebuilds handlers while the active pen remains captured.
      const next = bind(1);
      next.onPointerMove(end, 0.9, pen);
      expect(annotations.draft).toMatchObject({ pageIndex: 1, tool, start, current: end });
      next.onPointerEnd(false, pen);
      page.onPointerEnd(true, pen);
      page.onPointerEnd(false, pen);
      expect(annotations.draft).toBeNull();
      expect(annotations.tool).toBe("select");
      expect(handlers.onPointerEnd).toHaveBeenCalledTimes(2);
      expect(emitMutation).toHaveBeenCalledTimes(1);
      expect(addAnnotation).toHaveBeenCalledTimes(1);
      await settle();
      const kind =
        tool === "rectangle" || tool === "redact" ? { type: tool } : { type: tool, quads: [rect] };
      expect(annotations.annotations).toMatchObject([{ pageIndex: 1, kind, rect }]);
      expect(annotations.history).toEqual({ canUndo: true, canRedo: false });
    },
  );

  it("ignores another page and a second finger without moving or ending the first touch", async () => {
    const { bind, annotations, handlers, requestUpdate, emitMutation, settle } = setup("rectangle");
    const owner = bind(0);
    const other = bind(1);
    const first = 12;
    const second = 13;
    expect(other.onPointerStart(0, outside, undefined, second)).toBe(false);
    expect(handlers.onPointerStart).not.toHaveBeenCalled();
    expect(owner.onPointerStart(0, start, undefined, first)).toBe(true);
    const draft = annotations.draft;
    expect(owner.onPointerStart(0, outside, undefined, second)).toBe(false);
    expect(other.onPointerStart(1, outside, undefined, second)).toBe(false);
    for (const [layer, id] of [
      [owner, second],
      [other, first],
      [other, second],
    ] as const) {
      layer.onPointerMove(outside, undefined, id);
      layer.onPointerEnd(false, id);
      layer.onPointerEnd(true, id);
    }
    expect(annotations.draft).toBe(draft);
    expect(annotations.draft?.current).toEqual(start);
    expect(handlers.onPointerStart).toHaveBeenCalledTimes(1);
    expect(handlers.onPointerMove).not.toHaveBeenCalled();
    expect(handlers.onPointerEnd).not.toHaveBeenCalled();
    expect(requestUpdate).toHaveBeenCalledTimes(1);
    expect(emitMutation).not.toHaveBeenCalled();

    owner.onPointerMove(end, undefined, first);
    owner.onPointerEnd(false, first);
    await settle();
    expect(annotations.annotations).toMatchObject([{ pageIndex: 0, rect }]);
    expect(emitMutation).toHaveBeenCalledTimes(1);
  });

  it("discards stale input after switching tools and records only the new pen stroke", async () => {
    const { bind, annotations, addAnnotation, settle } = setup("highlight");
    const old = bind(0);
    old.onPointerStart(0, outside, undefined, 3);
    annotations.setTool("ink");
    const next = bind(0);
    expect(next.onPointerStart(0, start, 0.9, 4)).toBe(true);
    old.onPointerMove(outside, 0.1, 3);
    old.onPointerEnd(true, 3);
    next.onPointerMove(end, 0.95, 4);
    old.onPointerEnd(false, 3);
    expect(annotations.draft?.pressures).toEqual([0.9, 0.95]);
    expect(addAnnotation).not.toHaveBeenCalled();
    next.onPointerEnd(false, 4);
    await settle();
    const kind = annotations.annotations[0]?.kind;
    expect(kind).toMatchObject({ type: "ink", strokes: [[start, end]] });
    if (kind?.type === "ink") expect(kind.strokeWidth).toBeGreaterThan(0.004);
    expect(addAnnotation).toHaveBeenCalledTimes(1);
  });

  it("keeps the redo branch intact after cancelling with the tool retained", async () => {
    const { bind, annotations, engine, addAnnotation, emitMutation, settle } = setup("underline");
    annotations.keepSelectedTool = true;
    const page = bind(0);
    page.onPointerStart(0, start, undefined, 21);
    page.onPointerMove(end, undefined, 21);
    page.onPointerEnd(false, 21);
    await settle();
    const saved = structuredClone(annotations.annotations);
    expect(saved).toHaveLength(1);
    expect(await annotations.undo(engine)).toBe(true);
    expect(annotations.annotations).toEqual([]);
    expect(annotations.history).toEqual({ canUndo: false, canRedo: true });

    page.onPointerStart(0, start, undefined, 22);
    page.onPointerMove(outside, undefined, 22);
    expect(annotations.draft?.current).toEqual(outside);
    page.onPointerEnd(true, 22);
    page.onPointerEnd(false, 22);
    expect(annotations.draft).toBeNull();
    expect(annotations.tool).toBe("underline");
    expect(addAnnotation).toHaveBeenCalledTimes(1);
    expect(emitMutation).toHaveBeenCalledTimes(1);
    expect(annotations.history).toEqual({ canUndo: false, canRedo: true });
    expect(await annotations.redo(engine)).toBe(true);
    expect(annotations.annotations).toEqual(saved);
    expect(annotations.history).toEqual({ canUndo: true, canRedo: false });
  });
});

describe("keyboard annotation placement feedback (#4226)", () => {
  const messages = getMessages("en").ui;

  it("ignores unrelated additions and announces its own receipt even at the same count", async () => {
    const { bind, annotations, engine, addAnnotation, saved, settle } = setup("note");
    const cursor = annotations.cursor;
    const existing = { id: "existing" } as Annotation;
    const unrelated = { id: "unrelated" } as Annotation;
    saved.push(existing);
    await annotations.syncFromEngine(engine);
    let complete: (() => void) | undefined;
    addAnnotation.mockImplementationOnce(
      (mark) =>
        new Promise((resolve) => {
          complete = () => {
            saved.splice(0, saved.length, mark);
            resolve(mark.id);
          };
        }),
    );
    const page = bind(0);
    page.onPointerStart(0, start, undefined, KEYBOARD_POINTER, "keyboard", cursor.placing());
    saved.push(unrelated);
    await annotations.syncFromEngine(engine);
    expect(cursor.status(messages)).toBe("");
    complete?.();
    await settle();
    expect(annotations.annotations).toHaveLength(1);
    expect(cursor.status(messages)).toBe(messages.annotationCursorAdded);
  });

  it("accepts only the latest drawn shape and publishes each success once", async () => {
    const { bind, annotations, addAnnotation, settle } = setup("rectangle");
    annotations.keepSelectedTool = true;
    const cursor = annotations.cursor;
    let completeFirst: ((id: string) => void) | undefined;
    addAnnotation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFirst = resolve;
        }),
    );
    const page = bind(0);
    page.onPointerStart(0, start, undefined, KEYBOARD_POINTER, "keyboard");
    page.onPointerMove(end, undefined, KEYBOARD_POINTER);
    page.onPointerEnd(false, KEYBOARD_POINTER, cursor.placing());
    page.onPointerStart(0, start, undefined, KEYBOARD_POINTER, "keyboard");
    page.onPointerMove(outside, undefined, KEYBOARD_POINTER);
    page.onPointerEnd(false, KEYBOARD_POINTER, cursor.placing());
    await vi.waitFor(() => expect(cursor.status(messages)).toBe(messages.annotationCursorAdded));
    const count = cursor.newsCount;
    completeFirst?.("first");
    await settle();
    expect(cursor.newsCount).toBe(count);
  });

  it("keeps refusals and cancelled drafts out of the success status", async () => {
    const { bind, annotations, addAnnotation, settle } = setup("note");
    const cursor = annotations.cursor;
    const page = bind(0);
    addAnnotation.mockResolvedValueOnce("");
    page.onPointerStart(0, start, undefined, KEYBOARD_POINTER, "keyboard", cursor.placing());
    await settle();
    expect(cursor.status(messages)).toBe("");
    annotations.setTool("rectangle");
    page.onPointerStart(0, start, undefined, KEYBOARD_POINTER, "keyboard");
    page.onPointerMove(end, undefined, KEYBOARD_POINTER);
    cursor.tell("cancelled");
    page.onPointerEnd(true, KEYBOARD_POINTER);
    expect(cursor.status(messages)).toBe(messages.annotationCursorCancelled);
    expect(addAnnotation).toHaveBeenCalledTimes(1);
  });
  it("leaves a rejected text placement unannounced", async () => {
    const { bind, annotations, addAnnotation, settle } = setup("note");
    const cursor = annotations.cursor;
    const failure = new Error("annotation save failed");
    addAnnotation.mockRejectedValueOnce(failure);
    annotations.noteText = "retry this note";
    bind(0).onPointerStart(0, start, undefined, KEYBOARD_POINTER, "keyboard", cursor.placing());
    await expect(settle()).rejects.toBe(failure);
    expect(annotations.noteText).toBe("retry this note");
    expect(cursor.status(messages)).toBe("");
  });
});
