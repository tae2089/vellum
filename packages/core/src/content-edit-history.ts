import type { NormalizedRect } from "./types.js";

export type ContentEditCommand =
  | {
      kind: "replace-text";
      pageIndex: number;
      objectIndex: number;
      before: string;
      after: string;
    }
  | {
      kind: "transform-image";
      pageIndex: number;
      objectIndex: number;
      before: NormalizedRect;
      after: NormalizedRect;
    };

// Reindexing mutates the stacks. Keep callers' commands and dispatched events independent.
function snapshot(cmd: ContentEditCommand): ContentEditCommand {
  return cmd.kind === "replace-text"
    ? { ...cmd }
    : { ...cmd, before: { ...cmd.before }, after: { ...cmd.after } };
}

export interface ContentEditHistoryState {
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

/**
 * Dedicated Undo/Redo command stack for inline PDF text and image content edits.
 */
export class ContentEditHistory {
  private readonly undoStack: ContentEditCommand[] = [];
  private readonly redoStack: ContentEditCommand[] = [];
  private readonly maxDepth: number;

  constructor(maxDepth = 50) {
    this.maxDepth = Math.max(1, Math.floor(maxDepth));
  }

  push(command: ContentEditCommand): void {
    this.undoStack.push(snapshot(command));
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  undo(): ContentEditCommand | null {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    this.redoStack.push(cmd);
    return snapshot(cmd);
  }

  redo(): ContentEditCommand | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    this.undoStack.push(cmd);
    return snapshot(cmd);
  }

  getState(): ContentEditHistoryState {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
    };
  }

  /** Remaps object indices on `pageIndex` after a fallback replacement shifts page object order (#419). */
  remapObjectIndex(pageIndex: number, oldIndex: number, newIndex: number): void {
    if (oldIndex === newIndex) return;
    const shift = (idx: number): number => {
      if (idx === oldIndex) return newIndex;
      if (oldIndex < newIndex && idx > oldIndex && idx <= newIndex) return idx - 1;
      if (newIndex < oldIndex && idx >= newIndex && idx < oldIndex) return idx + 1;
      return idx;
    };
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const cmd of stack) {
        if (cmd.pageIndex === pageIndex) {
          cmd.objectIndex = shift(cmd.objectIndex);
        }
      }
    }
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
