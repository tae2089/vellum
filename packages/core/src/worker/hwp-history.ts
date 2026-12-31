import { VellumError } from "../errors.js";
import {
  applyHwpEditOperation,
  assertRhwpOk,
  type HwpEditOperation,
  type HwpEditResult,
  type RhwpEditableDocument,
} from "./hwp-edit-ops.js";
import type {
  HwpDocumentEditSnapshot,
  HwpMemoSummary,
  HwpPictureSummary,
  HwpTableSummary,
} from "./hwp-edit-types.js";
import { readParagraphBoxes } from "./hwp-paragraph-boxes.js";

const HWPUNIT_PER_PX = 75;

interface RawControl {
  ctrlId?: string;
  list?: number;
  para?: number;
  controlIndex?: number;
  // biome-ignore lint/style/useNamingConvention: External @rhwp/core getControls JSON keys
  props?: { Width?: number; Height?: number };
}

interface RawMemo {
  id?: number;
  author?: string;
  text?: string;
  sectionIndex?: number;
  paraIndex?: number;
}

function parseJsonArray<T>(raw: string | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function readParagraphTexts(
  doc: RhwpEditableDocument,
  sectionIndex: number,
  paragraphCount: number,
): string[] | undefined {
  if (typeof doc.getTextRange !== "function" || typeof doc.getParagraphLength !== "function") {
    return undefined;
  }
  const limit = Math.min(paragraphCount, 500);
  const texts: string[] = [];
  for (let i = 0; i < limit; i++) {
    const len = Math.max(0, doc.getParagraphLength(sectionIndex, i));
    texts.push(len > 0 ? doc.getTextRange(sectionIndex, i, 0, len) : "");
  }
  return texts;
}

export function readHwpEditSnapshot(
  doc: RhwpEditableDocument,
  sectionIndex: number,
  canUndo: boolean,
  canRedo: boolean,
): HwpDocumentEditSnapshot {
  const sectionCount = Math.max(1, doc.getSectionCount?.() ?? 1);
  const safeSection = Math.max(0, Math.min(sectionCount - 1, sectionIndex));
  const paragraphCount = Math.max(1, doc.getParagraphCount?.(safeSection) ?? 1);
  const controls = parseJsonArray<RawControl>(doc.getControls?.());
  const tables: HwpTableSummary[] = [];
  const pictures: HwpPictureSummary[] = [];
  for (const ctrl of controls) {
    if (typeof ctrl.para !== "number" || typeof ctrl.controlIndex !== "number") continue;
    const sec = typeof ctrl.list === "number" ? ctrl.list : 0;
    if (ctrl.ctrlId === "tbl") {
      tables.push({
        index: tables.length,
        sectionIndex: sec,
        paraIndex: ctrl.para,
        controlIndex: ctrl.controlIndex,
      });
    } else if (ctrl.ctrlId === "gso") {
      const widthHu = typeof ctrl.props?.Width === "number" ? ctrl.props.Width : 24000;
      const heightHu = typeof ctrl.props?.Height === "number" ? ctrl.props.Height : 15000;
      pictures.push({
        index: pictures.length,
        sectionIndex: sec,
        paraIndex: ctrl.para,
        controlIndex: ctrl.controlIndex,
        widthPx: Math.max(16, Math.round(widthHu / HWPUNIT_PER_PX)),
        heightPx: Math.max(16, Math.round(heightHu / HWPUNIT_PER_PX)),
      });
    }
  }
  const rawMemos = parseJsonArray<RawMemo>(doc.getMemoList?.());
  const memos: HwpMemoSummary[] = rawMemos
    .filter((m): m is RawMemo & { id: number } => typeof m.id === "number")
    .map((m) => ({
      id: m.id,
      author: typeof m.author === "string" ? m.author : "",
      text: typeof m.text === "string" ? m.text : "",
      sectionIndex: typeof m.sectionIndex === "number" ? m.sectionIndex : 0,
      paraIndex: typeof m.paraIndex === "number" ? m.paraIndex : 0,
    }));
  const paragraphTexts = readParagraphTexts(doc, safeSection, paragraphCount);
  const paragraphBoxes = readParagraphBoxes(doc, safeSection, paragraphCount);
  return {
    sectionCount,
    paragraphCount,
    paragraphTexts,
    paragraphBoxes,
    canUndo,
    canRedo,
    tables,
    pictures,
    memos,
  };
}

export class HwpSnapshotHistory {
  private undoStack: number[] = [];
  private redoStack: number[] = [];

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  private maxDepth(doc: RhwpEditableDocument): number {
    return Math.min(40, Math.max(1, (doc.snapshotCapacity?.() ?? 50) - 2));
  }

  recordBeforeEdit(doc: RhwpEditableDocument): void {
    if (typeof doc.saveSnapshot !== "function") return;
    const cap = this.maxDepth(doc);
    while (this.undoStack.length >= cap) {
      const oldest = this.undoStack.shift();
      if (oldest !== undefined) doc.discardSnapshot?.(oldest);
    }
    this.undoStack.push(doc.saveSnapshot());
    for (const id of this.redoStack) doc.discardSnapshot?.(id);
    this.redoStack = [];
  }

  rollbackLast(doc: RhwpEditableDocument): void {
    const last = this.undoStack.pop();
    if (last !== undefined) doc.discardSnapshot?.(last);
  }

  undo(doc: RhwpEditableDocument, assertOk: (raw: unknown, op: "undo") => void): void {
    const prev = this.undoStack.pop();
    if (prev === undefined) return;
    if (typeof doc.restoreSnapshot !== "function" || typeof doc.saveSnapshot !== "function") {
      throw new VellumError("PAGE_OPERATION_FAILED", "@rhwp/core does not expose snapshot undo.");
    }
    const current = doc.saveSnapshot();
    try {
      assertOk(doc.restoreSnapshot(prev), "undo");
    } catch (err) {
      doc.discardSnapshot?.(current);
      this.undoStack.push(prev);
      throw err;
    }
    doc.discardSnapshot?.(prev);
    this.redoStack.push(current);
    doc.clearRenderCaches?.();
  }

  redo(doc: RhwpEditableDocument, assertOk: (raw: unknown, op: "redo") => void): void {
    const next = this.redoStack.pop();
    if (next === undefined) return;
    if (typeof doc.restoreSnapshot !== "function" || typeof doc.saveSnapshot !== "function") {
      throw new VellumError("PAGE_OPERATION_FAILED", "@rhwp/core does not expose snapshot redo.");
    }
    const current = doc.saveSnapshot();
    try {
      assertOk(doc.restoreSnapshot(next), "redo");
    } catch (err) {
      doc.discardSnapshot?.(current);
      this.redoStack.push(next);
      throw err;
    }
    doc.discardSnapshot?.(next);
    this.undoStack.push(current);
    doc.clearRenderCaches?.();
  }

  reset(doc?: RhwpEditableDocument | null): void {
    if (doc) {
      for (const id of this.undoStack) doc.discardSnapshot?.(id);
      for (const id of this.redoStack) doc.discardSnapshot?.(id);
    }
    this.undoStack = [];
    this.redoStack = [];
  }
}

export function executeRuntimeHwpEdit(
  doc: RhwpEditableDocument,
  history: HwpSnapshotHistory,
  command: HwpEditOperation,
  readPages: () => import("../types.js").PageInfo[],
): HwpEditResult {
  const secIdx = "sectionIndex" in command && command.sectionIndex ? command.sectionIndex : 0;
  if (command.op === "inspectDocument") {
    const pages = readPages();
    return {
      applied: true,
      pageCount: pages.length,
      op: command.op,
      pages,
      snapshot: readHwpEditSnapshot(doc, secIdx, history.canUndo, history.canRedo),
    };
  }
  let res: HwpEditResult;
  if (command.op === "undo") {
    history.undo(doc, assertRhwpOk);
    res = { applied: true, pageCount: Math.max(1, doc.pageCount()), op: command.op };
  } else if (command.op === "redo") {
    history.redo(doc, assertRhwpOk);
    res = { applied: true, pageCount: Math.max(1, doc.pageCount()), op: command.op };
  } else {
    history.recordBeforeEdit(doc);
    try {
      res = applyHwpEditOperation(doc, command);
    } catch (err) {
      history.rollbackLast(doc);
      throw err;
    }
  }
  const pages = readPages();
  return {
    ...res,
    pageCount: pages.length,
    pages,
    snapshot: readHwpEditSnapshot(doc, secIdx, history.canUndo, history.canRedo),
  };
}
