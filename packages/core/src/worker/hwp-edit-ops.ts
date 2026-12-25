import { VellumError } from "../errors.js";

export interface HwpCharFormat {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSizePt?: number;
  color?: string;
}

export interface HwpParaFormat {
  align?: "left" | "center" | "right" | "justify";
  lineSpacing?: number;
}

export type HwpEditOperation =
  | { op: "insertParagraph"; sectionIndex: number; paraIndex: number; text: string }
  | { op: "deleteParagraph"; sectionIndex: number; paraIndex: number }
  | { op: "deleteText"; sectionIndex: number; paraIndex: number; start: number; end: number }
  | {
      op: "deleteRange";
      sectionIndex: number;
      startPara: number;
      startOffset: number;
      endPara: number;
      endOffset: number;
    }
  | {
      op: "applyCharFormat";
      sectionIndex: number;
      paraIndex: number;
      start: number;
      end: number;
      format: HwpCharFormat;
    }
  | { op: "applyParaFormat"; sectionIndex: number; paraIndex: number; format: HwpParaFormat }
  | { op: "createTable"; sectionIndex: number; paraIndex: number; rows: number; cols: number }
  | { op: "deleteTableRow"; tableIndex: number; rowIndex: number }
  | { op: "deleteTableColumn"; tableIndex: number; colIndex: number }
  | {
      op: "insertPicture";
      sectionIndex: number;
      paraIndex: number;
      bytes: Uint8Array;
      mimeType: string;
    }
  | { op: "insertMemo"; sectionIndex: number; paraIndex: number; author: string; text: string }
  | { op: "insertMemoReply"; memoId: string; author: string; text: string };

export interface RhwpEditableDocument {
  pageCount(): number;
  getPageInfo(pageNum: number): string;
  renderPageSvg(pageNum: number): string;
  getPageText(pageIndex: number): string;
  clearRenderCaches?(): void;
  insertParagraph?(sectionIndex: number, paraIndex: number, text: string): void;
  deleteParagraph?(sectionIndex: number, paraIndex: number): void;
  deleteText?(sectionIndex: number, paraIndex: number, start: number, end: number): void;
  deleteRange?(
    sectionIndex: number,
    startPara: number,
    startOffset: number,
    endPara: number,
    endOffset: number,
  ): void;
  applyCharFormat?(
    sectionIndex: number,
    paraIndex: number,
    start: number,
    end: number,
    formatJson: string,
  ): void;
  applyParaFormat?(sectionIndex: number, paraIndex: number, formatJson: string): void;
  createTable?(sectionIndex: number, paraIndex: number, rows: number, cols: number): void;
  deleteTableRow?(tableIndex: number, rowIndex: number): void;
  deleteTableColumn?(tableIndex: number, colIndex: number): void;
  insertPicture?(sectionIndex: number, paraIndex: number, data: Uint8Array, mimeType: string): void;
  insertMemo?(sectionIndex: number, paraIndex: number, author: string, text: string): void;
  insertMemoReply?(memoId: string, author: string, text: string): void;
}

export interface RhwpBlankFactory {
  createBlankDocument?(): RhwpEditableDocument;
}

export interface HwpEditResult {
  applied: boolean;
  pageCount: number;
  op: HwpEditOperation["op"];
}

function requireMethod<T extends object, K extends keyof T>(doc: T, key: K): NonNullable<T[K]> {
  const fn = doc[key];
  if (typeof fn !== "function") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `@rhwp/core build does not expose editing method "${String(key)}".`,
    );
  }
  return fn as NonNullable<T[K]>;
}

/** Creates a blank HWP document via `@rhwp/core` when supported. */
export function createBlankHwpDocument(factory: RhwpBlankFactory): RhwpEditableDocument {
  if (typeof factory.createBlankDocument !== "function") {
    throw new VellumError("WASM_LOAD_FAILED", "@rhwp/core does not expose createBlankDocument().");
  }
  return factory.createBlankDocument();
}

/** Applies a typed editing command to an `@rhwp/core` document and invalidates render caches (#1047). */
export function applyHwpEditOperation(
  doc: RhwpEditableDocument,
  command: HwpEditOperation,
): HwpEditResult {
  switch (command.op) {
    case "insertParagraph":
      requireMethod(doc, "insertParagraph").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.text,
      );
      break;
    case "deleteParagraph":
      requireMethod(doc, "deleteParagraph").call(doc, command.sectionIndex, command.paraIndex);
      break;
    case "deleteText":
      requireMethod(doc, "deleteText").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.start,
        command.end,
      );
      break;
    case "deleteRange":
      requireMethod(doc, "deleteRange").call(
        doc,
        command.sectionIndex,
        command.startPara,
        command.startOffset,
        command.endPara,
        command.endOffset,
      );
      break;
    case "applyCharFormat":
      requireMethod(doc, "applyCharFormat").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.start,
        command.end,
        JSON.stringify(command.format),
      );
      break;
    case "applyParaFormat":
      requireMethod(doc, "applyParaFormat").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        JSON.stringify(command.format),
      );
      break;
    case "createTable":
      requireMethod(doc, "createTable").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.rows,
        command.cols,
      );
      break;
    case "deleteTableRow":
      requireMethod(doc, "deleteTableRow").call(doc, command.tableIndex, command.rowIndex);
      break;
    case "deleteTableColumn":
      requireMethod(doc, "deleteTableColumn").call(doc, command.tableIndex, command.colIndex);
      break;
    case "insertPicture":
      requireMethod(doc, "insertPicture").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.bytes,
        command.mimeType,
      );
      break;
    case "insertMemo":
      requireMethod(doc, "insertMemo").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.author,
        command.text,
      );
      break;
    case "insertMemoReply":
      requireMethod(doc, "insertMemoReply").call(doc, command.memoId, command.author, command.text);
      break;
  }
  doc.clearRenderCaches?.();
  return { applied: true, pageCount: Math.max(1, doc.pageCount()), op: command.op };
}
