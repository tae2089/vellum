import type { Annotation, VellumEngine } from "@vellum-sdk/core";
import { describe, expect, it, vi } from "vitest";
import { annotationToolbarState } from "../src/components/annotation-toolbar.js";
import { ownRedactionEdits } from "../src/controllers/annotation-access.js";
import { AnnotationController } from "../src/controllers/annotation-controller.js";
import { dispatchViewerShortcut } from "../src/controllers/keyboard-controller.js";
import {
  buildViewerShellProps,
  createViewerKeyArgs,
} from "../src/controllers/viewer-shell-props.js";

function redaction(id: string, author: string | null, applied = false): Annotation {
  return {
    id,
    author,
    pageIndex: 0,
    createdAt: null,
    rect: { x: 0.1, y: 0.2, width: 0.2, height: 0.1 },
    color: { r: 0, g: 0, b: 0, a: 255 },
    kind: { type: "redact", overlayText: null, applied },
  };
}

function fixture(items: Annotation[] = [redaction("own", "Reviewer")]) {
  const controller = new AnnotationController();
  controller.permissions = { restrictToOwnAuthor: true, currentUser: "Reviewer" };
  controller.annotations = items;
  controller.history = { canUndo: true, canRedo: true };
  const doc = {};
  const engine = {
    getState: () => ({ loaded: true, document: doc }),
    listAnnotations: vi.fn(async () => items),
    getHistoryState: vi.fn(async () => ({ canUndo: true, canRedo: true })),
    undo: vi.fn(async () => true),
    redo: vi.fn(async () => true),
    importXfdf: vi.fn(async () => 1),
    exportXfdf: vi.fn(async () => "<xfdf/>"),
    applyRedactions: vi.fn(async (regions: readonly unknown[]) => ({
      appliedRegions: regions.length,
      pagesModified: 1,
      removedObjects: 1,
    })),
    removeAnnotation: vi.fn(async (id: string) => {
      items = items.filter((a) => a.id !== id);
      return true;
    }),
  } as unknown as VellumEngine;
  return { controller, engine };
}

describe("restrictToOwnAuthor (#1637)", () => {
  it("blocks global history and XFDF import even if every visible annotation is owned", async () => {
    const { controller, engine } = fixture();
    expect(annotationToolbarState(controller).canEditAll).toBe(false);
    expect(await controller.undo(engine)).toBe(false);
    expect(await controller.redo(engine)).toBe(false);
    expect(await controller.importXfdf(engine, "<xfdf/>")).toBe(0);
    expect(engine.undo).not.toHaveBeenCalled();
    expect(engine.redo).not.toHaveBeenCalled();
    expect(engine.importXfdf).not.toHaveBeenCalled();
    expect(await controller.exportXfdf(engine)).toBe("<xfdf/>");

    controller.permissions = {};
    expect(annotationToolbarState(controller).canEditAll).toBe(true);
    expect(await controller.undo(engine)).toBe(true);
    expect(await controller.redo(engine)).toBe(true);
    expect(await controller.importXfdf(engine, "<xfdf/>")).toBe(1);
  });

  it("checks XFDF access before picking, reading and accepting the file", async () => {
    const { controller, engine } = fixture();
    const pickFile = vi.fn();
    const props = buildViewerShellProps({
      annotations: controller,
      engine,
      pickFile,
      importXfdf: engine.importXfdf,
      emitError: vi.fn(),
    } as never);
    const file = { text: vi.fn(async () => "<xfdf/>") };
    const event = { target: { files: [file] } } as unknown as Event;
    props.onImportXfdfClick();
    props.onImportXfdfFile(event);
    expect(pickFile).not.toHaveBeenCalled();
    expect(file.text).not.toHaveBeenCalled();

    controller.permissions = {};
    props.onImportXfdfClick();
    expect(pickFile).toHaveBeenCalledWith("#xfdf-picker");
    props.onImportXfdfFile(event);
    expect(file.text).toHaveBeenCalledTimes(1);
    controller.permissions = { restrictToOwnAuthor: true };
    await Promise.resolve();
    expect(engine.importXfdf).not.toHaveBeenCalled();
    controller.permissions = {};
    props.onImportXfdfFile(event);
    await Promise.resolve();
    expect(engine.importXfdf).toHaveBeenCalledWith("<xfdf/>");
  });

  it.each(["Other", null])("rejects the entire refreshed batch with author %s", async (author) => {
    const own = redaction("own", "Reviewer");
    const { controller, engine } = fixture([own, redaction("other", author)]);
    // The UI has not received the second annotation yet.
    controller.annotations = [own];
    expect(annotationToolbarState(controller).canApplyRedactions).toBe(true);
    expect(await controller.applyPendingRedactions(engine)).toEqual({
      appliedRegions: 0,
      pagesModified: 0,
      removedObjects: 0,
    });
    expect(engine.applyRedactions).not.toHaveBeenCalled();
    expect(engine.removeAnnotation).not.toHaveBeenCalled();
    expect(annotationToolbarState(controller)).toMatchObject({
      pendingRedactionCount: 2,
      canApplyRedactions: false,
    });
    controller.permissions = {};
    await controller.applyPendingRedactions(engine);
    expect(engine.applyRedactions).toHaveBeenCalledWith([
      { pageIndex: 0, rect: own.rect },
      { pageIndex: 0, rect: own.rect },
    ]);
    expect(engine.removeAnnotation).toHaveBeenCalledTimes(2);
  });

  it("allows owned pending redactions and leaves applied marks by other authors alone", async () => {
    const { controller, engine } = fixture([
      redaction("own", " REVIEWER "),
      redaction("other", "Other", true),
    ]);
    expect(annotationToolbarState(controller).canApplyRedactions).toBe(true);
    expect((await controller.applyPendingRedactions(engine)).appliedRegions).toBe(1);
    expect(engine.removeAnnotation).toHaveBeenCalledTimes(1);
    expect(engine.removeAnnotation).toHaveBeenCalledWith("own");
    expect(controller.annotations.map((a) => a.id)).toEqual(["other"]);
  });

  it("retains all marks when the adapter reports only a partial application", async () => {
    const marks = [redaction("a", "Reviewer"), redaction("b", "Reviewer")];
    const { controller, engine } = fixture(marks);
    vi.mocked(engine.applyRedactions).mockResolvedValueOnce({
      appliedRegions: 1,
      pagesModified: 1,
      removedObjects: 1,
    });
    await controller.applyPendingRedactions(engine);
    expect(engine.removeAnnotation).not.toHaveBeenCalled();
    expect(controller.getPendingRedactions()).toEqual(marks);
  });

  it("counts only the edits it made when the engine drops the marks itself (#4543)", async () => {
    const marks = [redaction("a", "Reviewer"), redaction("b", "Reviewer")];
    const { controller, engine } = fixture(marks);
    const kept = await controller.applyPendingRedactions(engine);
    expect(ownRedactionEdits(kept)).toBe(3);

    const own = fixture(marks);
    vi.mocked(own.engine.applyRedactions).mockImplementationOnce(async () => {
      for (const { id } of marks) await own.engine.removeAnnotation(id);
      return { appliedRegions: 2, pagesModified: 1, removedObjects: 1 };
    });
    const dropped = await own.controller.applyPendingRedactions(own.engine);
    expect(ownRedactionEdits(dropped)).toBe(1);
    expect(own.controller.getPendingRedactions()).toEqual([]);
  });

  it("checks the current author after synchronization and ignores superseded reads", async () => {
    const { controller, engine } = fixture();
    const first = controller.applyPendingRedactions(engine);
    controller.permissions.currentUser = null;
    expect((await first).appliedRegions).toBe(0);
    controller.permissions.currentUser = "Reviewer";
    const second = controller.applyPendingRedactions(engine);
    await controller.syncFromEngine(engine);
    expect((await second).appliedRegions).toBe(0);
    expect(engine.applyRedactions).not.toHaveBeenCalled();
    expect(engine.removeAnnotation).not.toHaveBeenCalled();
  });

  it("keeps history and delete shortcuts aligned with toolbar access when switching users", () => {
    const { controller } = fixture();
    controller.selectAnnotation("own");
    const actions = {
      onOpenSearch: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onDeleteSelected: vi.fn(),
      onCloseSignatureModal: vi.fn(),
      onCloseSearch: vi.fn(),
      onResetSelection: vi.fn(),
    };
    const args = () => createViewerKeyArgs(true, controller, false, false, actions);
    const history = () => {
      dispatchViewerShortcut({ key: "z", ctrlKey: true }, args());
      dispatchViewerShortcut({ key: "z", metaKey: true, shiftKey: true }, args());
      dispatchViewerShortcut({ key: "y", ctrlKey: true }, args());
    };
    history();
    expect(actions.onUndo).not.toHaveBeenCalled();
    expect(actions.onRedo).not.toHaveBeenCalled();
    expect(annotationToolbarState(controller).hasSelection).toBe(true);
    dispatchViewerShortcut({ key: "Delete" }, args());
    expect(actions.onDeleteSelected).toHaveBeenCalledTimes(1);
    controller.permissions.currentUser = "Other";
    expect(annotationToolbarState(controller).hasSelection).toBe(false);
    const preventDefault = vi.fn();
    dispatchViewerShortcut({ key: "Backspace", preventDefault }, args());
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(actions.onDeleteSelected).toHaveBeenCalledTimes(1);
    controller.permissions = {};
    history();
    expect(actions.onUndo).toHaveBeenCalledOnce();
    expect(actions.onRedo).toHaveBeenCalledTimes(2);
    expect(annotationToolbarState(controller).hasSelection).toBe(true);
  });
});
