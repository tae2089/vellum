import type { PageInfo, Rotation, VellumLocale } from "@vellum/core";
import { html, nothing, render } from "lit";
import type { PrintBudgetDecision, PrintProgressEvent } from "../controllers/print-controller.js";
import {
  formatMegapixels,
  formatPrintScale,
  formatPrintTemplate,
  getPrintMessages,
} from "../controllers/print-messages.js";
import {
  estimatePrintPixelUsage,
  type PrintPixelEstimate,
  parsePrintPageRange,
} from "../controllers/print-pixel-budget.js";

export interface PrintBudgetDialogOptions {
  estimate: PrintPixelEstimate;
  pages: readonly PageInfo[] | undefined;
  rotation: Rotation;
  locale?: VellumLocale;
  trigger?: HTMLElement | null;
  signal?: AbortSignal;
}

export interface PrintProgressDialogHandle {
  update: (progress: PrintProgressEvent) => void;
  close: () => void;
}

function validateRangeInput(
  raw: string,
  opts: PrintBudgetDialogOptions,
): { pageIndices?: number[]; preview: string; error: string } {
  const ui = getPrintMessages(opts.locale);
  const { estimate } = opts;
  const parsed = parsePrintPageRange(raw, estimate.totalPages);
  if ("error" in parsed) {
    const error =
      parsed.error === "empty"
        ? ui.budgetRangeEmpty
        : parsed.error === "syntax"
          ? ui.budgetRangeSyntax
          : formatPrintTemplate(ui.budgetRangeOutOfRange, { total: estimate.totalPages });
    return { preview: "", error };
  }
  const rangeEstimate = estimatePrintPixelUsage(
    opts.pages,
    estimate.totalPages,
    parsed.pageIndices,
    estimate.requestedScale,
    opts.rotation,
    {
      maxTotalPixels: estimate.maxTotalPixels,
      maxPagePixels: estimate.maxPagePixels,
      minScale: estimate.minScale,
    },
  );
  const preview = formatPrintTemplate(ui.budgetRangePreview, {
    pages: parsed.pageIndices.length,
    estimated: formatMegapixels(rangeEstimate.estimatedTotalPixels),
    limit: formatMegapixels(estimate.maxTotalPixels),
  });
  if (rangeEstimate.exceedsBudget) {
    return {
      preview,
      error: formatPrintTemplate(ui.budgetRangeExceedsBudget, {
        estimated: formatMegapixels(rangeEstimate.estimatedTotalPixels),
        limit: formatMegapixels(estimate.maxTotalPixels),
      }),
    };
  }
  return { pageIndices: parsed.pageIndices, preview, error: "" };
}

export function requestPrintBudgetDecision(
  root: ShadowRoot,
  opts: PrintBudgetDialogOptions,
): Promise<PrintBudgetDecision> {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view || !root.isConnected || opts.signal?.aborted) {
    return Promise.resolve({ strategy: "cancel" });
  }

  const ui = getPrintMessages(opts.locale);
  const { estimate } = opts;
  let mode: "downscale" | "range" = estimate.canFitByDownscale ? "downscale" : "range";
  let rangeValue = estimate.suggestedRangeAtRequestedScale;

  const dialog = doc.createElement("dialog");
  dialog.className = "print-budget-dialog";
  dialog.dataset.testid = "print-budget-dialog";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "print-budget-title");

  const downscaleEstimate = estimatePrintPixelUsage(
    opts.pages,
    estimate.totalPages,
    Array.from({ length: estimate.totalPages }, (_, i) => i),
    estimate.recommendedScale,
    opts.rotation,
    {
      maxTotalPixels: estimate.maxTotalPixels,
      maxPagePixels: estimate.maxPagePixels,
      minScale: estimate.minScale,
    },
  );

  const lifetime = new view.AbortController();
  let settled = false;

  return new Promise<PrintBudgetDecision>((resolve) => {
    const finish = (decision: PrintBudgetDecision) => {
      if (settled) return;
      settled = true;
      lifetime.abort();
      if (dialog.open) dialog.close();
      dialog.remove();
      if (
        decision.strategy === "cancel" &&
        opts.trigger?.isConnected &&
        !opts.trigger.matches(":disabled")
      ) {
        opts.trigger.focus({ preventScroll: true });
      }
      resolve(decision);
    };

    const draw = () => {
      const rangeCheck = validateRangeInput(rangeValue, opts);
      const confirmDisabled = mode === "range" && Boolean(rangeCheck.error);
      render(
        html`
          <h2 id="print-budget-title">${ui.budgetDialogTitle}</h2>
          <p class="print-budget-summary" data-testid="print-budget-summary">
            ${formatPrintTemplate(ui.budgetDialogSummary, {
              pages: estimate.selectedPages,
              scale: formatPrintScale(estimate.requestedScale),
              estimated: formatMegapixels(estimate.estimatedTotalPixels),
              limit: formatMegapixels(estimate.maxTotalPixels),
            })}
          </p>
          <div class="print-budget-options">
            <label class="print-budget-option ${estimate.canFitByDownscale ? "" : "disabled"}">
              <input
                type="radio"
                name="print-budget-mode"
                value="downscale"
                data-action="budget-mode-downscale"
                .checked=${mode === "downscale"}
                ?disabled=${!estimate.canFitByDownscale}
                @change=${() => {
                  mode = "downscale";
                  draw();
                }}
              />
              <span class="print-budget-option-body">
                <span class="print-budget-option-title">
                  ${formatPrintTemplate(ui.budgetOptionDownscale, {
                    scale: formatPrintScale(estimate.recommendedScale),
                    pages: estimate.selectedPages,
                  })}
                </span>
                <span class="print-budget-option-hint">
                  ${
                    estimate.canFitByDownscale
                      ? formatPrintTemplate(ui.budgetOptionDownscaleHint, {
                          estimated: formatMegapixels(downscaleEstimate.estimatedTotalPixels),
                          limit: formatMegapixels(estimate.maxTotalPixels),
                        })
                      : formatPrintTemplate(ui.budgetOptionDownscaleUnavailable, {
                          minScale: formatPrintScale(estimate.minScale),
                          limit: formatMegapixels(estimate.maxTotalPixels),
                        })
                  }
                </span>
              </span>
            </label>
            <label class="print-budget-option">
              <input
                type="radio"
                name="print-budget-mode"
                value="range"
                data-action="budget-mode-range"
                .checked=${mode === "range"}
                @change=${() => {
                  mode = "range";
                  draw();
                }}
              />
              <span class="print-budget-option-body">
                <span class="print-budget-option-title">${ui.budgetOptionRange}</span>
                <div class="print-range-panel">
                  <label for="print-range-input">
                    ${formatPrintTemplate(ui.budgetRangeLabel, { total: estimate.totalPages })}
                  </label>
                  <input
                    id="print-range-input"
                    class="print-range-input"
                    data-testid="print-range-input"
                    type="text"
                    .value=${rangeValue}
                    placeholder=${formatPrintTemplate(ui.budgetRangePlaceholder, {
                      suggested: estimate.suggestedRangeAtRequestedScale,
                    })}
                    @focus=${() => {
                      if (mode !== "range") {
                        mode = "range";
                        draw();
                      }
                    }}
                    @input=${(event: Event) => {
                      mode = "range";
                      rangeValue = (event.target as HTMLInputElement).value;
                      draw();
                    }}
                  />
                  <span class="print-range-preview">
                    ${formatPrintTemplate(ui.budgetRangeSuggested, {
                      scale: formatPrintScale(estimate.requestedScale),
                      suggested: estimate.suggestedRangeAtRequestedScale,
                    })}
                  </span>
                  ${rangeCheck.preview ? html`<span class="print-range-preview" data-testid="print-range-preview">${rangeCheck.preview}</span>` : nothing}
                  ${mode === "range" && rangeCheck.error ? html`<span class="print-range-error" data-testid="print-range-error" role="alert">${rangeCheck.error}</span>` : nothing}
                </div>
              </span>
            </label>
          </div>
          <p class="print-dialog-escape">${ui.budgetEscapeHint}</p>
          <div class="print-dialog-actions">
            <button
              type="button"
              data-action="cancel-print-budget"
              @click=${() => finish({ strategy: "cancel" })}
            >
              ${ui.budgetActionCancel}
            </button>
            <button
              type="button"
              data-action="confirm-print"
              ?disabled=${confirmDisabled}
              @click=${() => {
                if (mode === "downscale" && estimate.canFitByDownscale) {
                  finish({ strategy: "downscale", scale: estimate.recommendedScale });
                  return;
                }
                const checked = validateRangeInput(rangeValue, opts);
                if (!checked.pageIndices || checked.error) return;
                finish({
                  strategy: "range",
                  pageIndices: checked.pageIndices,
                  scale: estimate.requestedScale,
                });
              }}
            >
              ${ui.budgetActionPrint}
            </button>
          </div>
        `,
        dialog,
        { creationScope: doc },
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        finish({ strategy: "cancel" });
      }
    };

    opts.signal?.addEventListener("abort", () => finish({ strategy: "cancel" }), {
      signal: lifetime.signal,
    });
    dialog.addEventListener("cancel", () => finish({ strategy: "cancel" }), {
      signal: lifetime.signal,
    });
    dialog.addEventListener("close", () => finish({ strategy: "cancel" }), {
      signal: lifetime.signal,
    });
    dialog.addEventListener("keydown", onKeyDown, { signal: lifetime.signal });

    draw();
    root.append(dialog);
    try {
      dialog.showModal();
    } catch {
      finish({ strategy: "cancel" });
    }
  });
}

export function openPrintProgressDialog(
  root: ShadowRoot,
  opts: { locale?: VellumLocale; onCancel: () => void },
): PrintProgressDialogHandle {
  const doc = root.ownerDocument;
  const ui = getPrintMessages(opts.locale);
  const dialog = doc.createElement("dialog");
  dialog.className = "print-progress-dialog";
  dialog.dataset.testid = "print-progress-dialog";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "print-progress-title");
  let closed = false;

  const paint = (done: number, total: number) => {
    render(
      html`
        <h2 id="print-progress-title">${ui.progressTitle}</h2>
        <progress class="print-progress-bar" max=${Math.max(1, total)} value=${done}></progress>
        <p class="print-progress-status" data-testid="print-progress-status">
          ${formatPrintTemplate(ui.progressStatus, { done, total })}
        </p>
        <div class="print-dialog-actions">
          <button
            type="button"
            data-action="cancel-print-prep"
            data-testid="cancel-print-prep"
            @click=${() => opts.onCancel()}
          >
            ${ui.progressCancel}
          </button>
        </div>
      `,
      dialog,
      { creationScope: doc },
    );
  };

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    opts.onCancel();
  });

  paint(0, 1);
  root.append(dialog);
  try {
    dialog.showModal();
  } catch {
    // Headless mocks without showModal still allow DOM assertions.
  }

  return {
    update(progress: PrintProgressEvent) {
      if (!closed) paint(progress.renderedPages, progress.totalPages);
    },
    close() {
      if (closed) return;
      closed = true;
      if (dialog.open) dialog.close();
      dialog.remove();
    },
  };
}

export function showPrintStatusNotice(
  root: ShadowRoot,
  opts: { message: string; kind: "warning" | "info"; locale?: VellumLocale },
): () => void {
  const existing = root.querySelector('[data-testid="print-status-notice"]');
  existing?.remove();

  const doc = root.ownerDocument;
  const ui = getPrintMessages(opts.locale);
  const banner = doc.createElement("div");
  banner.className = "print-status-notice";
  banner.dataset.testid = "print-status-notice";
  banner.dataset.kind = opts.kind;
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");

  const dismiss = () => banner.remove();
  render(
    html`
      <span data-testid="print-status-message">${opts.message}</span>
      <button
        type="button"
        data-action="dismiss-print-notice"
        aria-label=${ui.dismissNotice}
        @click=${dismiss}
      >
        ${ui.dismissNotice}
      </button>
    `,
    banner,
    { creationScope: doc },
  );
  root.append(banner);
  return dismiss;
}
