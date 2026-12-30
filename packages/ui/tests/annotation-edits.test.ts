import type { Annotation, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { annotationEdits } from "../src/controllers/annotation-edits.js";
import {
  handleViewerAnnotStart,
  setAnnotationInput,
} from "../src/controllers/viewer-annot-lifecycle.js";

function setup() {
  const annotations = new AnnotationController();
  annotations.setTool("note");
  annotations.noteText = "Draft";
  const initial = annotations.startDraft(0, { x: 0.25, y: 0.25 }, 0, "Note");
  if (!initial) throw new Error("missing test note");
  annotations.setTool("select");
  annotations.annotations = [initial];
  annotations.selectAnnotation(initial.id);
  const state = { document: { mimeType: "application/pdf" }, rotation: 0, loading: false };
  const commands: string[] = [];
  let current = initial;
  const engine = {
    getState: () => state,
    listAnnotations: async () => [structuredClone(current)],
    getHistoryState: async () => ({ canUndo: true, canRedo: false }),
    updateAnnotation: vi.fn(async (next: Annotation) => {
      commands.push(next.status ?? "move");
      current = next;
      return true;
    }),
    undo: async () => {
      commands.push("undo");
      return true;
    },
    addAnnotation: vi.fn(async () => {
      throw new Error("write failed");
    }),
  } as unknown as VellumEngine;
  const edits = annotationEdits({ annotations, engine, emitMutation: () => {} });
  return { annotations, edits, engine, initial, commands, state };
}
describe("annotation text and movement (#1269)", () => {
  it("applies repeated keys, a status change and undo in order using current geometry", async () => {
    const { annotations, edits, initial, engine, commands } = setup();
    const delta = { x: 0.01, y: 0 };
    await Promise.all([
      edits.move(initial, delta, 0),
      edits.move(initial, delta, 0),
      annotations.setAnnotationStatus(engine, initial.id, "accepted"),
      annotations.undo(engine),
    ]);
    expect(commands).toEqual(["move", "move", "accepted", "undo"]);
    expect(annotations.annotations[0].rect.x).toBeCloseTo(initial.rect.x + 0.02);
  });
  it.each(["permission", "replacement"])(
    "checks %s again before executing a queued move",
    async (reason) => {
      const { annotations, edits, initial, state, commands } = setup();
      const first = edits.move(initial, { x: 0.1, y: 0 }, 0);
      const second = edits.move(initial, { x: 0, y: 0.1 }, 0);
      if (reason === "permission") annotations.permissions.readOnly = true;
      else state.document = { ...state.document };
      expect(await first).toBe(true);
      expect(await second).toBe(false);
      expect(commands).toEqual(["move"]);
    },
  );
  it.each([undefined, "Another text", ""])(
    "restores a failed creation unless the draft changed to %s",
    async (next) => {
      const { annotations, engine } = setup();
      annotations.setTool("note");
      const pending: Promise<unknown>[] = [];
      handleViewerAnnotStart(
        annotations,
        engine,
        0,
        { x: 0.2, y: 0.3 },
        undefined,
        "ko",
        (p) => pending.push(p),
        () => {},
      );
      expect(annotations.noteText).toBe("");
      if (next !== undefined) setAnnotationInput(annotations, next);
      await expect(pending[0]).rejects.toThrow("write failed");
      expect(annotations.noteText).toBe(next ?? "Draft");
    },
  );
});
