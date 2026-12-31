import type { PageInfo } from "../types.js";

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
  spacingBeforePt?: number;
  spacingAfterPt?: number;
}

export type HwpEditOperation =
  | { op: "insertParagraph"; sectionIndex: number; paraIndex: number; text: string }
  | { op: "replaceParagraphText"; sectionIndex: number; paraIndex: number; text: string }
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
  | {
      op: "createTable";
      sectionIndex: number;
      paraIndex: number;
      charOffset?: number;
      rows: number;
      cols: number;
    }
  | {
      op: "deleteTableRow";
      tableIndex: number;
      rowIndex: number;
      sectionIndex?: number;
      paraIndex?: number;
      controlIndex?: number;
    }
  | {
      op: "deleteTableColumn";
      tableIndex: number;
      colIndex: number;
      sectionIndex?: number;
      paraIndex?: number;
      controlIndex?: number;
    }
  | {
      op: "insertPicture";
      sectionIndex: number;
      paraIndex: number;
      charOffset?: number;
      bytes: Uint8Array;
      mimeType: string;
      width?: number;
      height?: number;
      naturalWidthPx?: number;
      naturalHeightPx?: number;
      extension?: string;
      description?: string;
    }
  | {
      op: "insertMemo";
      sectionIndex: number;
      paraIndex: number;
      start?: number;
      end?: number;
      author: string;
      text: string;
    }
  | { op: "insertMemoReply"; memoId: string; author: string; text: string }
  | { op: "inspectDocument"; sectionIndex?: number }
  | { op: "undo" }
  | { op: "redo" }
  | { op: "updateMemo"; memoId: number; text: string }
  | { op: "deleteMemo"; memoId: number }
  | {
      op: "insertTableRow";
      tableIndex: number;
      rowIndex: number;
      below?: boolean;
      sectionIndex?: number;
      paraIndex?: number;
      controlIndex?: number;
    }
  | {
      op: "insertTableColumn";
      tableIndex: number;
      colIndex: number;
      right?: boolean;
      sectionIndex?: number;
      paraIndex?: number;
      controlIndex?: number;
    }
  | {
      op: "resizePicture";
      pictureIndex: number;
      width: number;
      height: number;
      sectionIndex?: number;
      paraIndex?: number;
      controlIndex?: number;
    }
  | {
      op: "deletePicture";
      pictureIndex: number;
      sectionIndex?: number;
      paraIndex?: number;
      controlIndex?: number;
    };

export interface HwpTableSummary {
  index: number;
  sectionIndex: number;
  paraIndex: number;
  controlIndex: number;
}

export interface HwpPictureSummary {
  index: number;
  sectionIndex: number;
  paraIndex: number;
  controlIndex: number;
  widthPx: number;
  heightPx: number;
}

export interface HwpMemoSummary {
  id: number;
  author: string;
  text: string;
  sectionIndex: number;
  paraIndex: number;
}

export interface HwpParagraphBox {
  pageIndex: number;
  sectionIndex: number;
  paraIndex: number;
  /** Normalized `[0..1]` box coordinates relative to unrotated page dimensions. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Estimated font size divided by page height for scale-invariant inline editing. */
  fontSizeRatio?: number;
  /** Paragraph spacing before in points (from HWP `spacingBeforeRaw / 200`). */
  spacingBeforePt?: number;
  /** Paragraph spacing after in points (from HWP `spacingAfterRaw / 200`). */
  spacingAfterPt?: number;
}

export interface HwpDocumentEditSnapshot {
  sectionCount: number;
  paragraphCount: number;
  paragraphTexts?: string[];
  paragraphBoxes?: HwpParagraphBox[];
  canUndo: boolean;
  canRedo: boolean;
  tables: HwpTableSummary[];
  pictures: HwpPictureSummary[];
  memos: HwpMemoSummary[];
}

export interface RhwpEditableDocument {
  pageCount(): number;
  getPageInfo(pageNum: number): string;
  renderPageSvg(pageNum: number): string;
  getPageText(pageIndex: number): string;
  getPageTextLayout?(pageNum: number): string;
  clearRenderCaches?(): void;
  getControls?(): string;
  getParagraphLength?(sectionIndex: number, paraIndex: number): number;
  getParaPropertiesAt?(sectionIndex: number, paraIndex: number): string;
  getTextRange?(sectionIndex: number, paraIndex: number, charOffset: number, count: number): string;
  insertParagraph?(sectionIndex: number, paraIndex: number): unknown;
  insertText?(sectionIndex: number, paraIndex: number, charOffset: number, text: string): unknown;
  deleteParagraph?(sectionIndex: number, paraIndex: number): unknown;
  deleteText?(sectionIndex: number, paraIndex: number, charOffset: number, count: number): unknown;
  deleteRange?(
    sectionIndex: number,
    startPara: number,
    startOffset: number,
    endPara: number,
    endOffset: number,
  ): unknown;
  applyCharFormat?(
    sectionIndex: number,
    paraIndex: number,
    start: number,
    end: number,
    formatJson: string,
  ): unknown;
  applyParaFormat?(sectionIndex: number, paraIndex: number, formatJson: string): unknown;
  createTable?(
    sectionIndex: number,
    paraIndex: number,
    charOffset: number,
    rows: number,
    cols: number,
  ): unknown;
  deleteTableRow?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
    rowIndex: number,
  ): unknown;
  deleteTableColumn?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
    colIndex: number,
  ): unknown;
  insertPicture?(
    sectionIndex: number,
    paraIndex: number,
    charOffset: number,
    cellPathJson: string,
    data: Uint8Array,
    width: number,
    height: number,
    naturalWidthPx: number,
    naturalHeightPx: number,
    extension: string,
    description: string,
    paperOffsetXHu?: number | null,
    paperOffsetYHu?: number | null,
  ): unknown;
  setPictureProperties?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
    propsJson: string,
  ): unknown;
  getPictureProperties?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
  ): string;
  deletePictureControl?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
  ): unknown;
  insertTableRow?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
    rowIndex: number,
    below: boolean,
  ): unknown;
  insertTableColumn?(
    sectionIndex: number,
    parentParaIndex: number,
    controlIndex: number,
    colIndex: number,
    right: boolean,
  ): unknown;
  getSectionCount?(): number;
  getParagraphCount?(sectionIndex: number): number;
  getMemoList?(): string;
  setMemoText?(id: number, text: string): unknown;
  removeMemo?(id: number): unknown;
  saveSnapshot?(): number;
  restoreSnapshot?(id: number): unknown;
  discardSnapshot?(id: number): void;
  snapshotCapacity?(): number;
  insertMemo?(
    sectionIndex: number,
    paraIndex: number,
    startCharIdx: number,
    endCharIdx: number,
    json: string,
  ): unknown;
  insertMemoReply?(parentId: number, json: string): unknown;
}

export interface RhwpBlankFactory {
  createBlankDocument?(): RhwpEditableDocument;
}

export interface HwpEditResult {
  applied: boolean;
  pageCount: number;
  op: HwpEditOperation["op"];
  pages?: PageInfo[];
  snapshot?: HwpDocumentEditSnapshot;
}
