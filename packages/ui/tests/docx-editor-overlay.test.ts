import { describe, expect, it, vi } from "vitest";
import { VellumDocxEditorOverlayElement } from "../src/components/docx-editor-overlay.js";

describe("VellumDocxEditorOverlayElement", () => {
  it("tracks paragraph edits, rich styles, alignment, add/delete, undo/redo, and save", () => {
    const el = new VellumDocxEditorOverlayElement();
    el.locale = "ko";
    el.paragraphs = [
      { index: 0, text: "제목" },
      { index: 1, text: "본문", bold: false },
    ];

    el.updateParagraphText(0, "수정된 제목");
    el.toggleParagraphStyle(1, "bold");
    el.toggleParagraphStyle(1, "italic");
    el.toggleParagraphStyle(1, "underline");
    el.setParagraphAlign(0, "center");
    el.addParagraph("추가된 문단");
    expect(el.paragraphs).toHaveLength(3);

    // Undo/redo addParagraph
    expect(el.undo()).toBe(true);
    expect(el.paragraphs).toHaveLength(2);
    expect(el.redo()).toBe(true);
    expect(el.paragraphs).toHaveLength(3);

    // Delete added paragraph
    el.deleteParagraph(2);
    expect(el.paragraphs).toHaveLength(2);

    const spy = vi.fn();
    el.addEventListener("vellum-docx-save", spy);
    el.handleSave();

    expect(spy).toHaveBeenCalledTimes(1);
    const event = spy.mock.calls[0]?.[0] as CustomEvent;
    expect(event.detail).toEqual([
      { index: 0, text: "수정된 제목", align: "center" },
      { index: 1, text: "본문", bold: true, italic: true, underline: true },
    ]);
  });
});
