import type { Rotation, VellumLocale } from "@vellum-sdk/core";
import type { PrintPixelBudgetOptions, PrintPixelEstimate } from "./print-pixel-budget.js";

export type PrintPartialReason = "page-range" | "pixel-budget" | null;
export type PrintResultStatus =
  "printed" | "cancelled" | "budget-exceeded" | "aborted-doc-changed" | "empty";

export interface PrintBudgetDecision {
  strategy: "downscale" | "range" | "cap-pages" | "cancel";
  scale?: number;
  /** Zero-based print-layout indices in first-occurrence order. Repeated indices are ignored. */
  pageIndices?: readonly number[];
}

export interface PrintProgressEvent {
  renderedPages: number;
  totalPages: number;
  currentPageIndex: number;
  accumulatedPixels: number;
  maxTotalPixels: number;
}

export interface PrintResult {
  status: PrintResultStatus;
  printedPages: number;
  /** Number of distinct print pages requested before budget restrictions. */
  requestedPages: number;
  documentPageCount: number;
  isPartial: boolean;
  partialReason: PrintPartialReason;
  requestedScale: number;
  appliedScale: number;
  scaleReduced: boolean;
  totalPixels: number;
  maxTotalPixels: number;
  releasedAssets: number;
  pageRangeSummary: string;
}

export interface PrintDocumentOptions {
  /** Use a localized title only for the temporary print document. */
  genericPrintTitle?: boolean;
  locale?: VellumLocale;
  scale?: number;
  rotation?: Rotation;
  includeAnnotations?: boolean;
  /**
   * Optional zero-based screen page indices. Each screen page is selected once,
   * in the order it first appears. All paper pages for a selected screen page
   * are included in their layout order.
   */
  pageIndices?: readonly number[];
  /** Optional total / per-page pixel budget guard (#1534). */
  pixelBudget?: PrintPixelBudgetOptions;
  /** Fallback strategy when pixels exceed the budget without `onBudgetExceeded`. */
  budgetOverflowMode?: "downscale" | "cap-pages" | "error";
  /**
   * Interactive hook letting callers pick downscale, page range, or cancel.
   * An explicit screen selection supplies its allowed print-layout indices.
   * A range decision is restricted to those indices when they are supplied.
   */
  onBudgetExceeded?: (
    estimate: PrintPixelEstimate,
    allowedPageIndices?: readonly number[],
  ) => PrintBudgetDecision | Promise<PrintBudgetDecision>;
  /** AbortSignal to cancel print preparation or rendering immediately (#1534). */
  signal?: AbortSignal;
  onProgress?: (progress: PrintProgressEvent) => void;
  onPartialPrint?: (result: PrintResult) => void;
  onResult?: (result: PrintResult) => void;
  onAssetsReleased?: (releasedCount: number) => void;
}
