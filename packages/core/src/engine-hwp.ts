import type { EngineEdits } from "./engine-edits.js";
import { VellumError } from "./errors.js";
import type { DocumentAdapter, DocumentInfo } from "./types.js";
import type { HwpEditOperation, HwpEditResult } from "./worker/hwp-edit-ops.js";
import type { HwpExportOptions, HwpExportResult } from "./worker/hwp-export-ops.js";

export type { HwpEditOperation, HwpEditResult, HwpExportOptions, HwpExportResult };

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
): Promise<{ result: HwpEditResult; document: DocumentInfo | null }> {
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
  return { result, document: { ...doc, pages, pageCount } };
}

export async function runEngineHwpExport(
  adapter: DocumentAdapter,
  options: HwpExportOptions,
): Promise<HwpExportResult> {
  return requireHwpMethod(adapter, "exportDocument", "HWP export")(options);
}

export async function runEngineHwpExportPdf(adapter: DocumentAdapter): Promise<Uint8Array> {
  return requireHwpMethod(adapter, "exportToPdfBytes", "HWP PDF export")();
}

export function bindEngineHwpOps(
  edits: EngineEdits,
  requireAdapter: () => DocumentAdapter,
  getDocument: () => DocumentInfo | null,
  makeGuard: () => (message: string) => void,
  applyDocumentUpdate: (doc: DocumentInfo) => DocumentInfo,
) {
  return {
    applyEdit: (command: HwpEditOperation): Promise<HwpEditResult> =>
      edits.track(async () => {
        const out = await runEngineHwpEdit(requireAdapter(), getDocument(), command, makeGuard());
        if (out.document) applyDocumentUpdate(out.document);
        return out.result;
      }),
    exportDoc: (options: HwpExportOptions): Promise<HwpExportResult> =>
      runEngineHwpExport(requireAdapter(), options),
    exportPdf: (): Promise<Uint8Array> => runEngineHwpExportPdf(requireAdapter()),
  };
}
