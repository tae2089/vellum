import { VellumError } from "../errors.js";
import {
  checkedHwpPageCount,
  extractInsertedPictureCoords,
  mapHwpCharFormat,
  mapHwpParaFormat,
  parseRhwpErrorPayload,
  resolveHwpPictureMeta,
} from "./hwp-edit-helpers.js";
import type {
  HwpEditOperation,
  HwpEditResult,
  RhwpBlankFactory,
  RhwpEditableDocument,
} from "./hwp-edit-types.js";

export type {
  HwpCharFormat,
  HwpEditOperation,
  HwpEditResult,
  HwpParaFormat,
  RhwpBlankFactory,
  RhwpEditableDocument,
} from "./hwp-edit-types.js";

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

function throwRhwpError(raw: unknown, op: HwpEditOperation["op"]): never {
  const payload = parseRhwpErrorPayload(raw);
  const msg = payload?.code
    ? `HWP "${op}" failed [${payload.code}]: ${payload.message}`
    : `HWP "${op}" failed: ${payload?.message ?? String(raw)}`;
  throw new VellumError("PAGE_OPERATION_FAILED", msg);
}

function assertRhwpOk(raw: unknown, op: HwpEditOperation["op"]): void {
  if (parseRhwpErrorPayload(raw)) throwRhwpError(raw, op);
}

interface RhwpControlEntry {
  ctrlId?: string;
  list?: number;
  para?: number;
  controlIndex?: number;
}

function resolveTableCoords(
  doc: RhwpEditableDocument,
  command: {
    op: "deleteTableRow" | "deleteTableColumn";
    tableIndex: number;
    sectionIndex?: number;
    paraIndex?: number;
    controlIndex?: number;
  },
): { sectionIndex: number; paraIndex: number; controlIndex: number } {
  if (
    command.sectionIndex !== undefined &&
    command.paraIndex !== undefined &&
    command.controlIndex !== undefined
  ) {
    return {
      sectionIndex: command.sectionIndex,
      paraIndex: command.paraIndex,
      controlIndex: command.controlIndex,
    };
  }
  if (!Number.isInteger(command.tableIndex) || command.tableIndex < 0) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid tableIndex (${command.tableIndex}) for ${command.op}.`,
    );
  }
  const rawControls = requireMethod(doc, "getControls").call(doc);
  let controls: RhwpControlEntry[] = [];
  try {
    const parsed: unknown = JSON.parse(rawControls);
    if (Array.isArray(parsed)) controls = parsed as RhwpControlEntry[];
  } catch (cause) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Failed to parse HWP control list.", { cause });
  }
  const tables = controls.filter((c) => c.ctrlId === "tbl");
  const target = tables[command.tableIndex];
  if (
    !target ||
    typeof target.para !== "number" ||
    typeof target.controlIndex !== "number" ||
    (target.list !== undefined && typeof target.list !== "number")
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Table index ${command.tableIndex} not found (available: ${tables.length}).`,
    );
  }
  return {
    sectionIndex: command.sectionIndex ?? target.list ?? 0,
    paraIndex: target.para,
    controlIndex: target.controlIndex,
  };
}

function applyReplaceParagraphText(
  doc: RhwpEditableDocument,
  command: Extract<HwpEditOperation, { op: "replaceParagraphText" }>,
): void {
  const existingLen = Math.max(
    0,
    doc.getParagraphLength?.(command.sectionIndex, command.paraIndex) ?? 0,
  );
  if (existingLen > 0) {
    assertRhwpOk(
      requireMethod(doc, "deleteText").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        0,
        existingLen,
      ),
      command.op,
    );
  }
  if (command.text.length > 0) {
    assertRhwpOk(
      requireMethod(doc, "insertText").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        0,
        command.text,
      ),
      command.op,
    );
  }
}

function applyInsertPicture(
  doc: RhwpEditableDocument,
  command: Extract<HwpEditOperation, { op: "insertPicture" }>,
): void {
  const meta = resolveHwpPictureMeta(command.bytes, command.mimeType, command);
  const offset =
    command.charOffset ?? doc.getParagraphLength?.(command.sectionIndex, command.paraIndex) ?? 0;
  // @rhwp/core insertPicture takes 13 positional args (#1113); treatAsChar keeps it inline.
  const raw = requireMethod(doc, "insertPicture").call(
    doc,
    command.sectionIndex,
    command.paraIndex,
    offset,
    "[]",
    command.bytes,
    meta.width,
    meta.height,
    meta.naturalWidthPx,
    meta.naturalHeightPx,
    meta.extension,
    meta.description,
    undefined,
    undefined,
  );
  assertRhwpOk(raw, command.op);
  const c = doc.setPictureProperties ? extractInsertedPictureCoords(raw) : null;
  if (c && doc.setPictureProperties) {
    const props = JSON.stringify({ treatAsChar: true });
    assertRhwpOk(
      doc.setPictureProperties(command.sectionIndex, c.paraIdx, c.controlIdx, props),
      command.op,
    );
  }
}

function applyInsertParagraph(
  doc: RhwpEditableDocument,
  command: Extract<HwpEditOperation, { op: "insertParagraph" }>,
): void {
  // @rhwp/core insertParagraph takes 2 args; text must be inserted via insertText (#1110).
  assertRhwpOk(
    requireMethod(doc, "insertParagraph").call(doc, command.sectionIndex, command.paraIndex),
    command.op,
  );
  if (command.text.length > 0) {
    assertRhwpOk(
      requireMethod(doc, "insertText").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        0,
        command.text,
      ),
      command.op,
    );
  }
}

function applyDeleteText(
  doc: RhwpEditableDocument,
  command: Extract<HwpEditOperation, { op: "deleteText" }>,
): void {
  if (
    !Number.isInteger(command.start) ||
    !Number.isInteger(command.end) ||
    command.start < 0 ||
    command.end < command.start
  ) {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Invalid deleteText range [${command.start}, ${command.end}).`,
    );
  }
  const count = command.end - command.start;
  if (count === 0) return;
  // @rhwp/core deleteText expects (section, para, charOffset, count), NOT end (#1108).
  assertRhwpOk(
    requireMethod(doc, "deleteText").call(
      doc,
      command.sectionIndex,
      command.paraIndex,
      command.start,
      count,
    ),
    command.op,
  );
}

function applyTableEdit(
  doc: RhwpEditableDocument,
  command: Extract<
    HwpEditOperation,
    { op: "createTable" | "deleteTableRow" | "deleteTableColumn" }
  >,
): void {
  if (command.op === "createTable") {
    // @rhwp/core createTable expects (section, para, charOffset, rows, cols) (#1111).
    assertRhwpOk(
      requireMethod(doc, "createTable").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        command.charOffset ?? 0,
        command.rows,
        command.cols,
      ),
      command.op,
    );
    return;
  }
  const coords = resolveTableCoords(doc, command);
  if (command.op === "deleteTableRow") {
    assertRhwpOk(
      requireMethod(doc, "deleteTableRow").call(
        doc,
        coords.sectionIndex,
        coords.paraIndex,
        coords.controlIndex,
        command.rowIndex,
      ),
      command.op,
    );
    return;
  }
  assertRhwpOk(
    requireMethod(doc, "deleteTableColumn").call(
      doc,
      coords.sectionIndex,
      coords.paraIndex,
      coords.controlIndex,
      command.colIndex,
    ),
    command.op,
  );
}

function applyMemoEdit(
  doc: RhwpEditableDocument,
  command: Extract<HwpEditOperation, { op: "insertMemo" | "insertMemoReply" }>,
): void {
  const payload = JSON.stringify({ author: command.author, text: command.text });
  if (command.op === "insertMemo") {
    const start = command.start ?? 0;
    const rawLen = doc.getParagraphLength?.(command.sectionIndex, command.paraIndex) ?? 0;
    const end = command.end ?? Math.max(start, rawLen);
    assertRhwpOk(
      requireMethod(doc, "insertMemo").call(
        doc,
        command.sectionIndex,
        command.paraIndex,
        start,
        end,
        payload,
      ),
      command.op,
    );
    return;
  }
  const parentId = Number(command.memoId);
  if (!Number.isSafeInteger(parentId) || parentId < 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Invalid memoId "${command.memoId}".`);
  }
  assertRhwpOk(requireMethod(doc, "insertMemoReply").call(doc, parentId, payload), command.op);
}

/** Creates a blank HWP document via `@rhwp/core` when supported. */
export function createBlankHwpDocument(factory: RhwpBlankFactory): RhwpEditableDocument {
  if (typeof factory.createBlankDocument !== "function") {
    throw new VellumError("WASM_LOAD_FAILED", "@rhwp/core does not expose createBlankDocument().");
  }
  return factory.createBlankDocument();
}

/** Applies a typed editing command to an `@rhwp/core` document and invalidates render caches (#1047, #1108-#1112). */
export function applyHwpEditOperation(
  doc: RhwpEditableDocument,
  command: HwpEditOperation,
): HwpEditResult {
  try {
    switch (command.op) {
      case "insertParagraph":
        applyInsertParagraph(doc, command);
        break;
      case "replaceParagraphText":
        applyReplaceParagraphText(doc, command);
        break;
      case "deleteParagraph":
        assertRhwpOk(
          requireMethod(doc, "deleteParagraph").call(doc, command.sectionIndex, command.paraIndex),
          command.op,
        );
        break;
      case "deleteText":
        applyDeleteText(doc, command);
        break;
      case "deleteRange":
        assertRhwpOk(
          requireMethod(doc, "deleteRange").call(
            doc,
            command.sectionIndex,
            command.startPara,
            command.startOffset,
            command.endPara,
            command.endOffset,
          ),
          command.op,
        );
        break;
      case "applyCharFormat":
        assertRhwpOk(
          requireMethod(doc, "applyCharFormat").call(
            doc,
            command.sectionIndex,
            command.paraIndex,
            command.start,
            command.end,
            JSON.stringify(mapHwpCharFormat(command.format)),
          ),
          command.op,
        );
        break;
      case "applyParaFormat":
        assertRhwpOk(
          requireMethod(doc, "applyParaFormat").call(
            doc,
            command.sectionIndex,
            command.paraIndex,
            JSON.stringify(mapHwpParaFormat(command.format)),
          ),
          command.op,
        );
        break;
      case "createTable":
      case "deleteTableRow":
      case "deleteTableColumn":
        applyTableEdit(doc, command);
        break;
      case "insertPicture":
        applyInsertPicture(doc, command);
        break;
      case "insertMemo":
      case "insertMemoReply":
        applyMemoEdit(doc, command);
        break;
    }
  } catch (err) {
    if (parseRhwpErrorPayload(err)) throwRhwpError(err, command.op);
    throw err;
  }
  doc.clearRenderCaches?.();
  const pageCount = Math.max(1, checkedHwpPageCount(doc.pageCount()));
  return { applied: true, pageCount, op: command.op };
}
