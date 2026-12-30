import { VellumError } from "../errors.js";
import type { HwpEditOperation, RhwpEditableDocument } from "./hwp-edit-types.js";

interface ControlEntry {
  ctrlId?: string;
  list?: number;
  para?: number;
  controlIndex?: number;
}

function requireFn<T extends object, K extends keyof T>(doc: T, key: K): NonNullable<T[K]> {
  const fn = doc[key];
  if (typeof fn !== "function") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `@rhwp/core build does not expose editing method "${String(key)}".`,
    );
  }
  return fn as NonNullable<T[K]>;
}

function resolveControlCoords(
  doc: RhwpEditableDocument,
  ctrlId: "tbl" | "gso",
  index: number,
  op: HwpEditOperation["op"],
  explicit: { sectionIndex?: number; paraIndex?: number; controlIndex?: number },
): { sectionIndex: number; paraIndex: number; controlIndex: number } {
  if (
    explicit.sectionIndex !== undefined &&
    explicit.paraIndex !== undefined &&
    explicit.controlIndex !== undefined
  ) {
    return {
      sectionIndex: explicit.sectionIndex,
      paraIndex: explicit.paraIndex,
      controlIndex: explicit.controlIndex,
    };
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new VellumError("PAGE_OPERATION_FAILED", `Invalid control index (${index}) for ${op}.`);
  }
  const rawControls = requireFn(doc, "getControls").call(doc);
  let controls: ControlEntry[] = [];
  try {
    const parsed: unknown = JSON.parse(rawControls);
    if (Array.isArray(parsed)) controls = parsed as ControlEntry[];
  } catch (cause) {
    throw new VellumError("PAGE_OPERATION_FAILED", "Failed to parse HWP control list.", { cause });
  }
  const matches = controls.filter((c) => c.ctrlId === ctrlId);
  const target = matches[index];
  if (!target || typeof target.para !== "number" || typeof target.controlIndex !== "number") {
    throw new VellumError(
      "PAGE_OPERATION_FAILED",
      `Control "${ctrlId}" index ${index} not found (available: ${matches.length}).`,
    );
  }
  return {
    sectionIndex: explicit.sectionIndex ?? target.list ?? 0,
    paraIndex: target.para,
    controlIndex: target.controlIndex,
  };
}

export type ExtraHwpEditOp = Extract<
  HwpEditOperation,
  | { op: "updateMemo" }
  | { op: "deleteMemo" }
  | { op: "insertTableRow" }
  | { op: "insertTableColumn" }
  | { op: "deleteTableRow" }
  | { op: "deleteTableColumn" }
  | { op: "resizePicture" }
  | { op: "deletePicture" }
>;

export function applyExtraHwpEditOp(
  doc: RhwpEditableDocument,
  command: ExtraHwpEditOp,
  assertOk: (raw: unknown, op: HwpEditOperation["op"]) => void,
): void {
  switch (command.op) {
    case "updateMemo":
      assertOk(requireFn(doc, "setMemoText").call(doc, command.memoId, command.text), command.op);
      return;
    case "deleteMemo":
      assertOk(requireFn(doc, "removeMemo").call(doc, command.memoId), command.op);
      return;
    case "insertTableRow": {
      const c = resolveControlCoords(doc, "tbl", command.tableIndex, command.op, command);
      assertOk(
        requireFn(doc, "insertTableRow").call(
          doc,
          c.sectionIndex,
          c.paraIndex,
          c.controlIndex,
          command.rowIndex,
          command.below ?? true,
        ),
        command.op,
      );
      return;
    }
    case "insertTableColumn": {
      const c = resolveControlCoords(doc, "tbl", command.tableIndex, command.op, command);
      assertOk(
        requireFn(doc, "insertTableColumn").call(
          doc,
          c.sectionIndex,
          c.paraIndex,
          c.controlIndex,
          command.colIndex,
          command.right ?? true,
        ),
        command.op,
      );
      return;
    }
    case "deleteTableRow": {
      const c = resolveControlCoords(doc, "tbl", command.tableIndex, command.op, command);
      assertOk(
        requireFn(doc, "deleteTableRow").call(
          doc,
          c.sectionIndex,
          c.paraIndex,
          c.controlIndex,
          command.rowIndex,
        ),
        command.op,
      );
      return;
    }
    case "deleteTableColumn": {
      const c = resolveControlCoords(doc, "tbl", command.tableIndex, command.op, command);
      assertOk(
        requireFn(doc, "deleteTableColumn").call(
          doc,
          c.sectionIndex,
          c.paraIndex,
          c.controlIndex,
          command.colIndex,
        ),
        command.op,
      );
      return;
    }
    case "resizePicture": {
      const c = resolveControlCoords(doc, "gso", command.pictureIndex, command.op, command);
      const props = JSON.stringify({
        width: Math.max(100, Math.round(command.width)),
        height: Math.max(100, Math.round(command.height)),
      });
      assertOk(
        requireFn(doc, "setPictureProperties").call(
          doc,
          c.sectionIndex,
          c.paraIndex,
          c.controlIndex,
          props,
        ),
        command.op,
      );
      return;
    }
    case "deletePicture": {
      const c = resolveControlCoords(doc, "gso", command.pictureIndex, command.op, command);
      assertOk(
        requireFn(doc, "deletePictureControl").call(
          doc,
          c.sectionIndex,
          c.paraIndex,
          c.controlIndex,
        ),
        command.op,
      );
      return;
    }
  }
}
