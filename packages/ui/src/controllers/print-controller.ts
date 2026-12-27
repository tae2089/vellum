import { getMessages, type Rotation, type VellumEngine, type VellumUiMessages } from "@vellum/core";
import {
  estimatePrintPixelUsage,
  formatPageRangeSummary,
  resolvePrintPixelBudget,
} from "./print-pixel-budget.js";
import { resolveBudgetPlan, resolvePrintPageIndices } from "./print-plan.js";
import {
  buildPrintDocumentHtml,
  type EncodedPrintImage,
  printAnnotationScale,
  type RenderPlan,
  releasePrintImages,
  renderPrintPages,
  waitForFrameImages,
} from "./print-renderer.js";
import type {
  PrintBudgetDecision,
  PrintDocumentOptions,
  PrintPartialReason,
  PrintProgressEvent,
  PrintResult,
  PrintResultStatus,
} from "./print-types.js";

export type {
  PrintBudgetDecision,
  PrintDocumentOptions,
  PrintPartialReason,
  PrintProgressEvent,
  PrintResult,
  PrintResultStatus,
};
export { buildPrintDocumentHtml, printAnnotationScale };

export const DEFAULT_PRINT_SCALE = 2;

function makePrintResult(args: {
  status: PrintResultStatus;
  printedIndices: readonly number[];
  requestedPages: number;
  documentPageCount: number;
  partialReason: PrintPartialReason;
  requestedScale: number;
  appliedScale: number;
  totalPixels: number;
  maxTotalPixels: number;
  releasedAssets: number;
}): PrintResult {
  const printedPages = args.status === "printed" ? args.printedIndices.length : 0;
  const isPartial = printedPages > 0 && printedPages < args.documentPageCount;
  return {
    status: args.status,
    printedPages,
    requestedPages: args.requestedPages,
    documentPageCount: args.documentPageCount,
    isPartial,
    partialReason: isPartial ? (args.partialReason ?? "page-range") : null,
    requestedScale: args.requestedScale,
    appliedScale: args.appliedScale,
    scaleReduced: args.appliedScale < args.requestedScale,
    totalPixels: args.totalPixels,
    maxTotalPixels: args.maxTotalPixels,
    releasedAssets: args.releasedAssets,
    pageRangeSummary: formatPageRangeSummary(args.printedIndices),
  };
}

function emitResult(result: PrintResult, options?: PrintDocumentOptions): number {
  if (result.status === "printed" && result.isPartial) options?.onPartialPrint?.(result);
  options?.onResult?.(result);
  return result.status === "printed" ? result.printedPages : 0;
}

function emptyResult(
  status: PrintResultStatus,
  requestedPages: number,
  documentPageCount: number,
  requestedScale: number,
  appliedScale: number,
  maxTotalPixels: number,
): PrintResult {
  return makePrintResult({
    status,
    printedIndices: [],
    requestedPages,
    documentPageCount,
    partialReason: null,
    requestedScale,
    appliedScale,
    totalPixels: 0,
    maxTotalPixels,
    releasedAssets: 0,
  });
}

function resolvePrintTitle(
  docTitle: string,
  options?: Pick<PrintDocumentOptions, "genericPrintTitle" | "locale">,
): string {
  return options?.genericPrintTitle
    ? (getMessages(options.locale).ui as VellumUiMessages).genericPrintTitle
    : docTitle;
}

function createHiddenPrintIframe(): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.setAttribute("aria-hidden", "true");
  document.body.appendChild(iframe);
  return iframe;
}

async function printInHiddenIframe(args: {
  images: EncodedPrintImage[];
  title: string;
  isSameDoc: () => boolean;
  options?: PrintDocumentOptions;
}): Promise<{ status: PrintResultStatus; releasedAssets: number }> {
  const { images, title, isSameDoc, options } = args;
  const iframe = createHiddenPrintIframe();
  let iframeRemoved = false;
  const removeIframeOnce = () => {
    if (iframeRemoved) return;
    iframeRemoved = true;
    iframe.remove();
  };
  let status: PrintResultStatus = "printed";
  let releasedAssets = 0;
  try {
    const frameDoc = iframe.contentDocument;
    const frameWin = iframe.contentWindow;
    if (!frameDoc || !frameWin || !isSameDoc() || options?.signal?.aborted) {
      status = options?.signal?.aborted ? "cancelled" : "aborted-doc-changed";
      return { status, releasedAssets: 0 };
    }
    frameDoc.open();
    frameDoc.write(
      buildPrintDocumentHtml(
        images.map((item) => item.url),
        title,
        images.map((item) => item.orientation),
      ),
    );
    frameDoc.close();
    await waitForFrameImages(frameDoc, options?.signal);

    await new Promise<void>((resolve) => {
      setTimeout(() => {
        try {
          if (options?.signal?.aborted) {
            status = "cancelled";
            return;
          }
          if (!isSameDoc()) {
            status = "aborted-doc-changed";
            return;
          }
          frameWin.focus();
          frameWin.print();
        } finally {
          removeIframeOnce();
          releasedAssets = releasePrintImages(images, options?.onAssetsReleased);
          resolve();
        }
      }, 50);
    });
  } finally {
    removeIframeOnce();
    if (images.length > 0) {
      releasedAssets = releasePrintImages(images, options?.onAssetsReleased);
    }
  }
  return { status, releasedAssets };
}

async function prepareRenderPlan(
  pages: Parameters<typeof estimatePrintPixelUsage>[0],
  pageCount: number,
  requestedIndices: number[],
  requestedScale: number,
  rotation: Rotation,
  budget: ReturnType<typeof resolvePrintPixelBudget>,
  options?: PrintDocumentOptions,
): Promise<{ status: "ok"; plan: RenderPlan } | { status: "cancelled" | "budget-exceeded" }> {
  const estimate = estimatePrintPixelUsage(
    pages,
    pageCount,
    requestedIndices,
    requestedScale,
    rotation,
    budget,
  );
  let plan: RenderPlan | null = {
    pageIndices: requestedIndices,
    appliedScale: requestedScale,
    partialReason: requestedIndices.length < pageCount ? "page-range" : null,
  };
  if (estimate.exceedsBudget) {
    const decision = options?.onBudgetExceeded
      ? await options.onBudgetExceeded(estimate)
      : undefined;
    if (options?.signal?.aborted) return { status: "cancelled" };
    plan = resolveBudgetPlan(
      pages,
      pageCount,
      requestedIndices,
      requestedScale,
      rotation,
      estimate,
      decision,
      options,
    );
  }
  if (!plan) return { status: "cancelled" };
  if (plan.pageIndices.length === 0) return { status: "budget-exceeded" };
  return { status: "ok", plan };
}

export async function printDocumentHighDpi(
  engine: VellumEngine,
  options?: PrintDocumentOptions,
): Promise<number> {
  const doc = engine.getState().document;
  const requestedScale = options?.scale ?? DEFAULT_PRINT_SCALE;
  const budget = resolvePrintPixelBudget(options?.pixelBudget);
  const stop = (status: PrintResultStatus, req = 0, applied = requestedScale) =>
    emitResult(
      emptyResult(status, req, doc?.pageCount ?? 0, requestedScale, applied, budget.maxTotalPixels),
      options,
    );
  if (!doc || doc.pageCount === 0) return stop("empty");

  const requestedIndices = resolvePrintPageIndices(doc.pageCount, options?.pageIndices);
  if (options?.signal?.aborted) return stop("cancelled", requestedIndices.length);

  const rotation = options?.rotation ?? engine.getState().rotation;
  const prepared = await prepareRenderPlan(
    doc.pages,
    doc.pageCount,
    requestedIndices,
    requestedScale,
    rotation,
    budget,
    options,
  );
  if (prepared.status !== "ok") return stop(prepared.status, requestedIndices.length);

  const isSameDoc = () => engine.getState().loaded && engine.getState().document === doc;
  const rendered = await renderPrintPages({
    engine,
    plan: prepared.plan,
    rotation,
    includeAnnotations: options?.includeAnnotations ?? true,
    maxTotalPixels: budget.maxTotalPixels,
    isActive: isSameDoc,
    signal: options?.signal,
    onProgress: options?.onProgress,
    onAssetsReleased: options?.onAssetsReleased,
  });
  if (rendered.status !== "ready" || rendered.images.length === 0) {
    const status: PrintResultStatus =
      rendered.status === "ready" ? "budget-exceeded" : rendered.status;
    return stop(status, requestedIndices.length, prepared.plan.appliedScale);
  }

  const printedIndices = rendered.images.map((item) => item.pageIndex);
  const partialReason: PrintPartialReason = rendered.budgetCapped
    ? "pixel-budget"
    : printedIndices.length < doc.pageCount
      ? (prepared.plan.partialReason ?? "page-range")
      : null;

  const outcome = await printInHiddenIframe({
    images: rendered.images,
    title: resolvePrintTitle(doc.title, options),
    isSameDoc,
    options,
  });
  return emitResult(
    makePrintResult({
      status: outcome.status,
      printedIndices: outcome.status === "printed" ? printedIndices : [],
      requestedPages: requestedIndices.length,
      documentPageCount: doc.pageCount,
      partialReason: outcome.status === "printed" ? partialReason : null,
      requestedScale,
      appliedScale: prepared.plan.appliedScale,
      totalPixels: rendered.totalPixels,
      maxTotalPixels: budget.maxTotalPixels,
      releasedAssets: outcome.releasedAssets,
    }),
    options,
  );
}
