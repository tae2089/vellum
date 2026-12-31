import type { EngineEdits } from "./engine-edits.js";
import { VellumError } from "./errors.js";
import type { DocumentAdapter, DocumentInfo } from "./types.js";
import type {
  HwpDocumentEditSnapshot,
  HwpEditOperation,
  HwpEditResult,
  HwpMemoSummary,
  HwpParagraphBox,
  HwpPictureSummary,
  HwpTableSummary,
} from "./worker/hwp-edit-ops.js";
import type { HwpExportOptions, HwpExportResult } from "./worker/hwp-export-ops.js";

export type {
  HwpDocumentEditSnapshot,
  HwpEditOperation,
  HwpEditResult,
  HwpExportOptions,
  HwpExportResult,
  HwpMemoSummary,
  HwpParagraphBox,
  HwpPictureSummary,
  HwpTableSummary,
};

interface HwpEditableAdapter extends DocumentAdapter {
  applyEdit?: (command: HwpEditOperation) => Promise<HwpEditResult>;
  exportDocument?: (options: HwpExportOptions) => Promise<HwpExportResult>;
  exportToPdfBytes?: () => Promise<Uint8Array>;
}

function requireHwpMethod<K extends "applyEdit" | "exportDocument" | "exportToPdfBytes">(
  adapter: DocumentAdapter,
  key: K,
  label: string,
): NonNullable<HwpEditableAdapter[K]> {
  const fn = (adapter as HwpEditableAdapter)[key];
  if (typeof fn !== "function") {
    throw new VellumError("PAGE_OPERATION_FAILED", `Active adapter lacks ${label}.`);
  }
  return fn.bind(adapter) as NonNullable<HwpEditableAdapter[K]>;
}

export async function runEngineHwpEdit(
  adapter: DocumentAdapter,
  doc: DocumentInfo | null,
  command: HwpEditOperation,
  guard: (message: string) => void,
  edits?: EngineEdits,
  applyDoc?: (updated: DocumentInfo) => void,
): Promise<{ result: HwpEditResult; document: DocumentInfo | null }> {
  const exec = async () => {
    const applyEdit = requireHwpMethod(adapter, "applyEdit", "HWP editing");
    const result = await applyEdit(command);
    guard("HWP edit discarded: active document changed.");
    if (!doc) return { result, document: null };
    const pages =
      result.pages && result.pages.length > 0
        ? result.pages
        : result.pageCount > 0 && result.pageCount !== doc.pages.length
          ? Array.from({ length: result.pageCount }, (_, i) => {
              const ref = doc.pages.at(-1) ?? { width: 595, height: 842, rotation: 0 as const };
              return (
                doc.pages[i] ?? { pageIndex: i, width: ref.width, height: ref.height, rotation: 0 }
              );
            })
          : doc.pages;
    const pageCount = result.pageCount > 0 ? result.pageCount : pages.length;
    const nextDoc = command.op === "inspectDocument" ? doc : { ...doc, pages, pageCount };
    if (command.op !== "inspectDocument") applyDoc?.(nextDoc);
    return { result, document: command.op === "inspectDocument" ? null : nextDoc };
  };
  return command.op === "inspectDocument" || !edits ? exec() : edits.track(exec);
}

export async function runEngineHwpExport(
  adapter: DocumentAdapter,
  options: HwpExportOptions,
  edits?: EngineEdits,
): Promise<HwpExportResult> {
  const generation = edits?.active;
  const revision = edits?.revision ?? 0;
  const result = await requireHwpMethod(adapter, "exportDocument", "HWP export")(options);
  edits?.markSaved(generation, revision);
  return result;
}

export async function runEngineHwpExportPdf(adapter: DocumentAdapter): Promise<Uint8Array> {
  return requireHwpMethod(adapter, "exportToPdfBytes", "HWP PDF export")();
}
