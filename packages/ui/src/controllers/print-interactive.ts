import type { Rotation, VellumEngine, VellumLocale } from "@vellum/core";
import {
  openPrintProgressDialog,
  type PrintProgressDialogHandle,
  requestPrintBudgetDecision,
  showPrintStatusNotice,
} from "../components/print-budget-dialog.js";
import { type PrintResult, printDocumentHighDpi } from "./print-controller.js";
import {
  formatMegapixels,
  formatPrintScale,
  formatPrintTemplate,
  getPrintMessages,
} from "./print-messages.js";
import type { PrintPixelBudgetOptions } from "./print-pixel-budget.js";
import { resolvePrintPageIndices } from "./print-plan.js";

export interface InteractivePrintHost {
  shadowRoot: ShadowRoot | null;
  locale?: VellumLocale;
  printPixelBudget?: PrintPixelBudgetOptions;
  getEngine: () => VellumEngine;
  dispatchEvent?: (event: Event) => boolean;
}

export function formatPrintResultNotice(
  result: PrintResult,
  locale?: VellumLocale,
): { message: string; kind: "warning" | "info" } | null {
  const ui = getPrintMessages(locale);
  if (result.status === "cancelled") {
    return { message: ui.cancelledNotice, kind: "info" };
  }
  if (result.status !== "printed") return null;
  if (!result.isPartial && !result.scaleReduced) return null;

  let message = "";
  if (result.isPartial) {
    const template =
      result.partialReason === "pixel-budget" ? ui.partialBudgetNotice : ui.partialRangeNotice;
    message = formatPrintTemplate(template, {
      total: result.documentPageCount,
      printed: result.printedPages,
      range: result.pageRangeSummary,
      limit: formatMegapixels(result.maxTotalPixels),
    });
  }
  if (result.scaleReduced) {
    const suffix = formatPrintTemplate(ui.scaleReducedSuffix, {
      requested: formatPrintScale(result.requestedScale),
      applied: formatPrintScale(result.appliedScale),
    });
    message = message ? `${message}${suffix}` : suffix.trim().replace(/^\(|\)$/g, "");
  }
  return { message, kind: result.isPartial ? "warning" : "info" };
}

export async function runInteractivePrint(
  host: InteractivePrintHost,
  options: {
    rotation?: Rotation;
    genericPrintTitle?: boolean;
    trigger?: HTMLElement | null;
    scale?: number;
    pageIndices?: readonly number[];
    signal?: AbortSignal;
    pixelBudget?: PrintPixelBudgetOptions;
  },
): Promise<PrintResult | null> {
  const root = host.shadowRoot;
  const engine = host.getEngine();
  const doc = engine.getState().document;
  if (!doc || !root) return null;
  root.querySelector?.('[data-testid="print-status-notice"]')?.remove();

  const controller = new AbortController();
  const externalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", externalAbort, { once: true });

  let progressDialog: PrintProgressDialogHandle | null = null;
  let capturedResult: PrintResult | null = null;
  const closeProgress = () => {
    progressDialog?.close();
    progressDialog = null;
  };
  try {
    await printDocumentHighDpi(engine, {
      rotation: options.rotation ?? engine.getState().rotation,
      genericPrintTitle: options.genericPrintTitle,
      locale: host.locale,
      scale: options.scale,
      pageIndices: options.pageIndices,
      pixelBudget: options.pixelBudget ?? host.printPixelBudget,
      signal: controller.signal,
      onBudgetExceeded: (estimate) =>
        requestPrintBudgetDecision(root, {
          estimate,
          pages: doc.printPages ?? doc.pages,
          allowedPageIndices:
            doc.printPages && options.pageIndices
              ? resolvePrintPageIndices(doc.pageCount, options.pageIndices, doc.printPages)
              : undefined,
          rotation: options.rotation ?? engine.getState().rotation,
          locale: host.locale,
          trigger: options.trigger,
          signal: controller.signal,
        }),
      onProgress: (progress) => {
        if (!progressDialog) {
          progressDialog = openPrintProgressDialog(root, {
            locale: host.locale,
            onCancel: () => controller.abort(),
          });
        }
        progressDialog.update(progress);
      },
      onResult: (result) => {
        capturedResult = result;
        closeProgress();
        const notice = formatPrintResultNotice(result, host.locale);
        if (notice) {
          showPrintStatusNotice(root, { ...notice, locale: host.locale });
        }
        if (typeof CustomEvent === "function") {
          host.dispatchEvent?.(
            new CustomEvent<PrintResult>("vellum-print-result", {
              detail: result,
              bubbles: true,
              composed: true,
            }),
          );
        }
      },
    });
    return capturedResult;
  } finally {
    options.signal?.removeEventListener("abort", externalAbort);
    closeProgress();
  }
}
