import { describe, expect, it } from "vitest";
import { VellumDocxEditorOverlayElement } from "../src/components/docx-editor-overlay.js";

describe("Batch 4: VellumDocxEditorOverlayElement edits & undo isolation", () => {
  it("#374/#375 marks untouched paragraphs unchanged and emits add/delete actions", () => {
    const el = new VellumDocxEditorOverlayElement();
    el.paragraphs = [
      { index: 0, text: "A" },
      { index: 1, text: "B" },
    ];

    const unchanged = el.collectEdits();
    expect(unchanged).toHaveLength(2);
    expect(unchanged[0]).toMatchObject({ index: 0, text: "A", unchanged: true });
    expect(unchanged[1]).toMatchObject({ index: 1, text: "B", unchanged: true });

    el.addParagraph("C");
    const withAdd = el.collectEdits();
    expect(withAdd.find((e) => e.index === 2)).toMatchObject({ text: "C", action: "add" });

    el.deleteParagraph(0);
    const withDel = el.collectEdits();
    expect(withDel.find((e) => e.index === 0)).toMatchObject({ action: "delete" });
  });

  it("#377 clears undo/redo history when reusing overlay for a new document", () => {
    const el = new VellumDocxEditorOverlayElement();
    el.paragraphs = [
      { index: 0, text: "A" },
      { index: 1, text: "B" },
    ];
    el.updateParagraphText(0, "A1");
    expect(el.canUndo).toBe(true);
    expect(el.undo()).toBe(true);
    expect(el.paragraphs[0]?.text).toBe("A");
    expect(el.redo()).toBe(true);
    expect(el.paragraphs[0]?.text).toBe("A1");

    // Load a brand-new document into the same overlay instance
    el.paragraphs = [{ index: 0, text: "X" }];
    expect(el.canUndo).toBe(false);
    expect(el.canRedo).toBe(false);
    expect(el.undo()).toBe(false);
    expect(el.paragraphs).toEqual([{ index: 0, text: "X" }]);
  });
});
