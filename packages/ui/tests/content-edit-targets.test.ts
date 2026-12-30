import type {
  ContentEditCommand,
  NormalizedRect,
  PdfImageObjectInfo,
  PdfTextObjectInfo,
} from "@vellum-sdk/core";
import { describe, expect, it } from "vitest";
import { VellumContentEditOverlayElement } from "../src/components/content-edit-overlay.js";

function rect(left: number): NormalizedRect {
  return { left, top: 0.1, width: 0.2, height: 0.1 };
}

function text(pageIndex: number, objectIndex: number, value: string): PdfTextObjectInfo {
  return {
    pageIndex,
    objectIndex,
    text: value,
    rect: rect(0.1),
    fontSize: 12,
    matrix: [1, 0, 0, 1, 60, 700],
  };
}

function image(pageIndex: number, objectIndex: number, left: number): PdfImageObjectInfo {
  return { pageIndex, objectIndex, rect: rect(left), pixelWidth: 400, pixelHeight: 300 };
}

type Kind = "text" | "image";

function fixture(kind: Kind) {
  const el = new VellumContentEditOverlayElement();
  el.textObjects = [text(0, 1, "First"), text(1, 1, "Second"), text(1, 3, "Third")];
  el.imageObjects = [image(0, 2, 0.1), image(1, 2, 0.2), image(1, 4, 0.3)];
  const events: { action: string; detail: ContentEditCommand }[] = [];
  for (const action of ["text", "image", "undo", "redo"]) {
    el.addEventListener(`vellum-content-edit-${action}`, (event) => {
      // A host keeping the original detail must see the indices from dispatch time.
      const detail = (event as CustomEvent<ContentEditCommand>).detail;
      events.push({ action, detail });
    });
  }
  const isText = kind === "text";
  const command: ContentEditCommand = isText
    ? { kind: "replace-text", pageIndex: 1, objectIndex: 1, before: "Second", after: "Edited" }
    : {
        kind: "transform-image",
        pageIndex: 1,
        objectIndex: 2,
        before: rect(0.2),
        after: rect(0.4),
      };
  const target = { kind, pageIndex: 1, objectIndex: command.objectIndex };
  function select(index: number) {
    if (isText) el.selectText(el.textObjects[index]);
    else el.selectImage(el.imageObjects[index]);
  }
  function apply() {
    if (isText) el.applyTextEdit();
    else el.applyImageTransform();
  }
  function values() {
    return isText ? el.textObjects.map((t) => t.text) : el.imageObjects.map((i) => ({ ...i.rect }));
  }
  function draft() {
    return isText ? el.draftText : el.draftRect;
  }
  function removeTarget() {
    if (isText) el.textObjects = el.textObjects.filter((_, index) => index !== 1);
    else el.imageObjects = el.imageObjects.filter((_, index) => index !== 1);
  }
  select(1);
  expect(draft()).toEqual(command.before);
  if (isText) el.draftText = "Edited";
  else el.draftRect = rect(0.4);
  return { el, events, command, target, select, apply, values, draft, removeTarget };
}

describe.each(["text", "image"] as const)("%s edit targets (#1361, #1362)", (kind) => {
  it("updates only the selected page and keeps its draft and events in sync", () => {
    const { el, events, command, target, apply, values, draft } = fixture(kind);
    const original = values();
    const edited = [original[0], command.after, original[2]];
    expect(el.selected).toEqual(target);
    apply();
    expect(values()).toEqual(edited);
    expect(el.canUndo).toBe(true);
    el.undo();
    expect(values()).toEqual(original);
    expect(draft()).toEqual(command.before);
    expect(el.canUndo).toBe(false);
    expect(el.canRedo).toBe(true);
    el.redo();
    expect(values()).toEqual(edited);
    expect(draft()).toEqual(command.after);
    expect(el.selected).toEqual(target);
    expect(el.canRedo).toBe(false);
    expect(events).toEqual([kind, "undo", "redo"].map((action) => ({ action, detail: command })));
  });

  it.each([0, 2])("preserves an uncommitted draft on sibling %i through undo and redo", (index) => {
    const { el, events, command, select, apply, values, draft } = fixture(kind);
    const original = values();
    apply();
    const { pageIndex, objectIndex } = (kind === "text" ? el.textObjects : el.imageObjects)[index];
    const selected = { kind, pageIndex, objectIndex };
    select(index);
    expect(el.selected).toEqual(selected);
    expect(draft()).toEqual(original[index]);
    if (kind === "text") el.draftText = "Pending";
    else el.draftRect = rect(0.6);
    const pending = kind === "text" ? "Pending" : rect(0.6);
    el.undo();
    expect(values()).toEqual(original);
    expect(draft()).toEqual(pending);
    expect(el.selected).toEqual(selected);
    el.redo();
    expect(values()).toEqual([original[0], command.after, original[2]]);
    expect(draft()).toEqual(pending);
    expect(el.selected).toEqual(selected);
    apply();
    expect(values()[index]).toEqual(pending);
    expect(values()[1]).toEqual(command.after);
    expect(events.at(-1)?.detail).toEqual({
      kind: command.kind,
      pageIndex,
      objectIndex,
      before: original[index],
      after: pending,
    });
  });

  it.each(["cleared", "another kind"])("leaves both drafts untouched for selection %s", (mode) => {
    const { el, events, command, apply, values } = fixture(kind);
    apply();
    if (mode === "cleared") el.selected = null;
    else if (kind === "text") {
      el.imageObjects = [image(1, command.objectIndex, 0.5)];
      el.selectImage(el.imageObjects[0]);
    } else {
      el.textObjects = [text(1, command.objectIndex, "Other")];
      el.selectText(el.textObjects[0]);
    }
    el.draftText = "Pending";
    el.draftRect = rect(0.6);
    apply();
    expect(events).toHaveLength(1);
    el.undo();
    expect(values()[1]).toEqual(command.before);
    expect(el.draftText).toBe("Pending");
    expect(el.draftRect).toEqual(rect(0.6));
    el.redo();
    expect(values()[1]).toEqual(command.after);
    expect(el.draftText).toBe("Pending");
    expect(el.draftRect).toEqual(rect(0.6));
  });

  it("keeps selection and both history stacks aligned when pages are reindexed", () => {
    const { el, events, command, target, apply, values, draft } = fixture(kind);
    const original = values();
    apply();
    el.applyObjectReindex(0, command.objectIndex, 5);
    expect(el.selected).toEqual(target);
    el.applyObjectReindex(1, command.objectIndex, 5);
    expect(el.selected).toEqual({ ...target, objectIndex: 5 });
    expect(el.textObjects.map((obj) => obj.objectIndex)).toEqual(
      kind === "text" ? [5, 5, 2] : [1, 1, 2],
    );
    expect(el.imageObjects.map((obj) => obj.objectIndex)).toEqual(
      kind === "image" ? [5, 5, 3] : [1, 1, 3],
    );
    el.undo();
    expect(values()).toEqual(original);
    expect(draft()).toEqual(command.before);
    el.applyObjectReindex(1, 5, 0);
    expect(el.selected).toEqual({ ...target, objectIndex: 0 });
    el.redo();
    expect(values()).toEqual([original[0], command.after, original[2]]);
    expect(draft()).toEqual(command.after);
    expect(events).toEqual([
      { action: kind, detail: command },
      { action: "undo", detail: { ...command, objectIndex: 5 } },
      { action: "redo", detail: { ...command, objectIndex: 0 } },
    ]);
  });

  it("does not apply a missing target to another page with the same object index", () => {
    const { el, events, apply, values, removeTarget } = fixture(kind);
    removeTarget();
    const original = values();
    apply();
    expect(values()).toEqual(original);
    expect(el.history.getState()).toMatchObject({ undoCount: 0, redoCount: 0 });
    expect(events).toEqual([]);
  });

  it("forwards history when its page is absent without mutating another page or its draft", () => {
    const { el, events, command, apply, select, values, draft, removeTarget } = fixture(kind);
    apply();
    removeTarget();
    select(0);
    const remaining = values();
    el.undo();
    expect(values()).toEqual(remaining);
    expect(draft()).toEqual(remaining[0]);
    el.redo();
    expect(values()).toEqual(remaining);
    expect(draft()).toEqual(remaining[0]);
    expect(events).toEqual([kind, "undo", "redo"].map((action) => ({ action, detail: command })));
  });
});
