import { assert, describe, expect, it } from "vitest";
import { type ContentEditCommand, ContentEditHistory } from "../src/content-edit-history.js";

function text(pageIndex: number, objectIndex = 2): ContentEditCommand {
  return {
    kind: "replace-text",
    pageIndex,
    objectIndex,
    before: `Page ${pageIndex + 1}`,
    after: `Edited page ${pageIndex + 1}`,
  };
}

function image(pageIndex: number, objectIndex = 4): ContentEditCommand {
  return {
    kind: "transform-image",
    pageIndex,
    objectIndex,
    before: { left: 0.1, top: pageIndex ? 0.3 : 0.2, width: 0.2, height: 0.2 },
    after: { left: 0.4, top: pageIndex ? 0.5 : 0.4, width: 0.3, height: 0.25 },
  };
}

function editedPages() {
  const history = new ContentEditHistory();
  history.push(text(0));
  history.push(text(1));
  history.push(image(0));
  history.push(image(1));
  return history;
}

describe("content edit targets on pages with matching object indices (#1361, #1362)", () => {
  it("returns the edited page, index and both values for each text and image undo and redo", () => {
    const history = editedPages();
    expect(history.getState()).toMatchObject({ undoCount: 4, redoCount: 0 });
    for (const edit of [image(1), image(0), text(1), text(0)]) {
      expect(history.undo()).toEqual(edit);
    }
    expect(history.undo()).toBeNull();
    for (const edit of [text(0), text(1), image(0), image(1)]) {
      expect(history.redo()).toEqual(edit);
    }
    expect(history.redo()).toBeNull();
  });

  it("reindexes two pushes of one command exactly once each and preserves caller snapshots", () => {
    const history = new ContentEditHistory();
    const command = text(1);
    history.push(command);
    history.push(command);
    const undone = history.undo();
    history.remapObjectIndex(1, 2, 4);
    expect(command).toEqual(text(1));
    expect(undone).toEqual(text(1));
    expect(history.undo()).toEqual(text(1, 4));
    expect(history.redo()).toEqual(text(1, 4));
    expect(history.redo()).toEqual(text(1, 4));
  });

  it("isolates both image rectangles and the address from mutations before and after undo and redo", () => {
    const history = new ContentEditHistory();
    const command = image(1);
    history.push(command);
    assert(command.kind === "transform-image");
    command.pageIndex = 0;
    command.before.left = 0;
    command.after.width = 0;

    const undone = history.undo();
    expect(undone).toEqual(image(1));
    assert(undone?.kind === "transform-image");
    undone.objectIndex = 7;
    undone.before.width = 0;
    undone.after.top = 0;
    history.remapObjectIndex(1, 4, 2);

    const redone = history.redo();
    expect(redone).toEqual(image(1, 2));
    history.remapObjectIndex(1, 2, 5);
    expect(redone).toEqual(image(1, 2));
    assert(redone?.kind === "transform-image");
    redone.pageIndex = 0;
    redone.before.top = 0;
    redone.after.left = 0;
    expect(history.undo()).toEqual(image(1, 5));
  });

  it.each([
    { from: 2, to: 4, textIndex: 4, imageIndex: 3 },
    { from: 4, to: 2, textIndex: 3, imageIndex: 2 },
  ])(
    "remaps only page two across both stacks when object $from moves to $to",
    ({ from, to, textIndex, imageIndex }) => {
      const history = editedPages();
      // Leave text edits on the undo stack and image edits on the redo stack.
      expect(history.undo()).toEqual(image(1));
      expect(history.undo()).toEqual(image(0));
      history.remapObjectIndex(1, from, to);
      expect(history.getState()).toMatchObject({ undoCount: 2, redoCount: 2 });

      expect(history.undo()).toEqual(text(1, textIndex));
      expect(history.undo()).toEqual(text(0));
      expect(history.redo()).toEqual(text(0));
      expect(history.redo()).toEqual(text(1, textIndex));
      expect(history.redo()).toEqual(image(0));
      expect(history.redo()).toEqual(image(1, imageIndex));

      // Moving the object back must restore both addresses, including the shifted neighbor.
      history.remapObjectIndex(1, to, from);
      for (const edit of [image(1), image(0), text(1), text(0)]) {
        expect(history.undo()).toEqual(edit);
      }
    },
  );
});
