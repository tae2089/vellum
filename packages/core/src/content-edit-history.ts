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
    this.undoStack.push(command);
    if (this.undoStack.length > this.maxDepth) {
      this.undoStack.shift();
    }
    this.redoStack.length = 0;
  }

  undo(): ContentEditCommand | null {
    const cmd = this.undoStack.pop();
    if (!cmd) return null;
    this.redoStack.push(cmd);
    return cmd;
  }

  redo(): ContentEditCommand | null {
    const cmd = this.redoStack.pop();
    if (!cmd) return null;
    this.undoStack.push(cmd);
    return cmd;
  }

  getState(): ContentEditHistoryState {
    return {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
    };
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}
