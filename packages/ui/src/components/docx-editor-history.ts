import type { DocxEditorParagraphItem } from "./docx-editor-overlay.js";

export type DocxEditorUndoEntry =
  | { kind: "text"; index: number; before: string; after: string }
  | { kind: "snapshot"; before: DocxEditorParagraphItem[]; after: DocxEditorParagraphItem[] };

const MAX_UNDO_ENTRIES = 200;

export function cloneDocxParagraphs(
  items: readonly DocxEditorParagraphItem[],
): DocxEditorParagraphItem[] {
  return items.map((p) => ({ ...p }));
}

/**
 * Auto-tidies DOCX paragraphs by trimming trailing whitespace, collapsing consecutive
 * duplicate empty paragraphs, and normalizing paragraph after-spacing to `6pt`.
 */
export function normalizeDocxParagraphs(
  items: readonly DocxEditorParagraphItem[],
  defaultAfterPt = 6,
): DocxEditorParagraphItem[] {
  const result: DocxEditorParagraphItem[] = [];
  let prevEmpty = false;
  for (const item of items) {
    const trimmed = item.text.replace(/[ \t]+$/gm, "").trimEnd();
    const isEmpty = trimmed.length === 0;
    if (isEmpty && prevEmpty) continue;
    prevEmpty = isEmpty;
    result.push({
      ...item,
      text: trimmed,
      spacingAfterPt: isEmpty ? 0 : defaultAfterPt,
    });
  }
  return result;
}

function applyText(
  items: readonly DocxEditorParagraphItem[],
  index: number,
  text: string,
): DocxEditorParagraphItem[] {
  return items.map((p) => (p.index === index ? { ...p, text } : p));
}

/**
 * Manages logical undo/redo history for the DOCX paragraph editor overlay (#1507).
 * Consecutive typing edits within the same paragraph coalesce into a single text
 * delta entry so long typing bursts never evict earlier edits in other paragraphs.
 */
export class DocxEditorHistory {
  private undoStack: DocxEditorUndoEntry[] = [];
  private redoStack: DocxEditorUndoEntry[] = [];
  private activeTextIndex: number | null = null;

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  reset(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.activeTextIndex = null;
  }

  private pushEntry(entry: DocxEditorUndoEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_UNDO_ENTRIES) {
      this.undoStack.shift();
    }
  }

  recordSnapshot(
    prev: readonly DocxEditorParagraphItem[],
    next: readonly DocxEditorParagraphItem[],
  ): void {
    this.activeTextIndex = null;
    this.redoStack = [];
    this.pushEntry({
      kind: "snapshot",
      before: cloneDocxParagraphs(prev),
      after: cloneDocxParagraphs(next),
    });
  }

  recordTextEdit(
    current: readonly DocxEditorParagraphItem[],
    index: number,
    nextText: string,
  ): DocxEditorParagraphItem[] | null {
    const target = current.find((p) => p.index === index);
    if (!target || target.text === nextText) return null;

    this.redoStack = [];
    const top = this.undoStack[this.undoStack.length - 1];
    if (this.activeTextIndex === index && top?.kind === "text" && top.index === index) {
      if (top.before === nextText) {
        this.undoStack.pop();
        this.activeTextIndex = null;
      } else {
        top.after = nextText;
      }
    } else {
      this.pushEntry({ kind: "text", index, before: target.text, after: nextText });
      this.activeTextIndex = index;
    }

    return applyText(current, index, nextText);
  }

  undo(current: readonly DocxEditorParagraphItem[]): DocxEditorParagraphItem[] | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.activeTextIndex = null;
    this.redoStack.push(entry);
    return entry.kind === "text"
      ? applyText(current, entry.index, entry.before)
      : cloneDocxParagraphs(entry.before);
  }

  redo(current: readonly DocxEditorParagraphItem[]): DocxEditorParagraphItem[] | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.activeTextIndex = null;
    this.undoStack.push(entry);
    return entry.kind === "text"
      ? applyText(current, entry.index, entry.after)
      : cloneDocxParagraphs(entry.after);
  }
}
