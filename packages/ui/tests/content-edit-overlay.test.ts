import { describe, expect, it } from "vitest";
import { VellumContentEditOverlayElement } from "../src/components/content-edit-overlay.js";

describe("VellumContentEditOverlayElement", () => {
  it("resolves page-less selections only when the object index is unique", () => {
    const el = new VellumContentEditOverlayElement();
    const first = {
      pageIndex: 0,
      objectIndex: 2,
      rect: { left: 0.1, top: 0.3, width: 0.3, height: 0.2 },
      pixelWidth: 400,
      pixelHeight: 300,
    };
    const second = { ...first, pageIndex: 1 };
    el.imageObjects = [first, second];
    el.selected = { kind: "image", objectIndex: 2 };
    el.draftRect = { ...first.rect, width: 0.5 };
    expect(el.selected).toBeNull();
    el.imageObjects = [first];
    el.selected = { kind: "image", objectIndex: 2 };
    el.imageObjects = [second];
    el.applyImageTransform();
    expect(el.imageObjects[0]?.rect.width).toBe(0.3);
    el.imageObjects = [first, second];
    el.selected = { kind: "image", objectIndex: 2 };
    el.applyImageTransform();
    expect(el.imageObjects.map((obj) => obj.rect.width)).toEqual([0.3, 0.3]);
    expect(el.canUndo).toBe(false);
    el.applyObjectReindex(0, 2, 4);
    expect(el.selected).toBeNull();

    el.selected = { kind: "image", objectIndex: 2 };
    el.applyImageTransform();
    expect(el.imageObjects.map((obj) => obj.rect.width)).toEqual([0.3, 0.5]);
    el.applyObjectReindex(1, 2, 4);
    expect(el.selected).toEqual({ kind: "image", pageIndex: 1, objectIndex: 4 });
    el.undo();
    expect(el.imageObjects.map((obj) => obj.rect.width)).toEqual([0.3, 0.3]);
  });

  it("applies inline text and image edits with Undo/Redo events", () => {
    const el = new VellumContentEditOverlayElement();
    const events: string[] = [];
    el.addEventListener("vellum-content-edit-text", () => events.push("text"));
    el.addEventListener("vellum-content-edit-image", () => events.push("image"));
    el.addEventListener("vellum-content-edit-undo", () => events.push("undo"));
    el.addEventListener("vellum-content-edit-redo", () => events.push("redo"));

    el.textObjects = [
      {
        objectIndex: 0,
        pageIndex: 0,
        text: "Old",
        rect: { left: 0.1, top: 0.1, width: 0.2, height: 0.05 },
        fontSize: 12,
        matrix: [1, 0, 0, 1, 60, 700],
      },
    ];
    el.imageObjects = [
      {
        objectIndex: 1,
        pageIndex: 0,
        rect: { left: 0.1, top: 0.3, width: 0.3, height: 0.2 },
        pixelWidth: 400,
        pixelHeight: 300,
      },
    ];

    const [firstText] = el.textObjects;
    const [firstImg] = el.imageObjects;
    expect(firstText && firstImg).toBeTruthy();
    if (!firstText || !firstImg) return;

    el.selectText(firstText);
    el.draftText = "New Text";
    el.applyTextEdit();
    expect(el.textObjects[0]?.text).toBe("New Text");

    el.selectImage(firstImg);
    el.draftRect = { left: 0.2, top: 0.4, width: 0.4, height: 0.25 };
    el.applyImageTransform();
    expect(el.imageObjects[0]?.rect.left).toBe(0.2);

    el.undo();
    expect(el.imageObjects[0]?.rect.left).toBe(0.1);
    el.redo();
    expect(el.imageObjects[0]?.rect.left).toBe(0.2);
    expect(events).toEqual(["text", "image", "undo", "redo"]);
  });
});
