import type { VellumLocale, VellumUiMessages, ViewerState } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";
import type { ViewerShellProps } from "./viewer-shell.js";

const FORMAT_LABELS: ReadonlyArray<[pattern: RegExp, label: string]> = [
  [/\.pdf\b|application\/pdf/i, "PDF"],
  [/\.docx\b|wordprocessingml/i, "DOCX"],
  [/\.xlsx\b|spreadsheetml/i, "XLSX"],
  [/\.pptx\b|presentationml/i, "PPTX"],
  [/\.hwpx?\b/i, "HWP"],
  [/\.png\b|image\/png/i, "PNG"],
  [/\.jpe?g\b|image\/jpeg/i, "JPG"],
  [/\.webp\b|image\/webp/i, "WebP"],
  [/\.tiff?\b|image\/tiff/i, "TIFF"],
  [/\.dxf\b/i, "DXF"],
  [/\.eml\b|\.msg\b|message\/rfc822/i, "EML/MSG"],
];

/**
 * Resolves the empty-state drop hint. When `fileAccept` restricts allowed formats,
 * lists only those enabled formats (#1499).
 */
export function resolveEmptyHint(
  messages: VellumUiMessages,
  fileAccept?: string,
  locale: VellumLocale = "en",
): string {
  const trimmed = fileAccept?.trim() ?? "";
  if (!trimmed) return messages.emptyHint;
  const labels: string[] = [];
  for (const [pattern, label] of FORMAT_LABELS) {
    if (pattern.test(trimmed) && !labels.includes(label)) {
      labels.push(label);
    }
  }
  if (labels.length === 0) return messages.emptyHint;
  const joined = labels.join(" / ");
  return locale === "ko"
    ? `${joined} 파일을 여기에 놓거나 파일 열기를 클릭하세요.`
    : `Drop a ${joined} file here, or click Open File.`;
}

/**
 * Renders a dismissible alert banner when opening another file fails while a document
 * is already open (#1345).
 */
export function renderLoadErrorBanner({
  viewerState,
  loadErrorNotice,
  renderInterruption,
  messages,
  onDismissLoadError: onDismiss,
}: Pick<
  ViewerShellProps,
  "viewerState" | "loadErrorNotice" | "renderInterruption" | "messages" | "onDismissLoadError"
>): TemplateResult | typeof nothing {
  if (viewerState?.loaded && !viewerState.loading && !loadErrorNotice && renderInterruption) {
    return html`<div role="alert" class="error-banner" data-testid="worker-interruption">${renderInterruption}</div>`;
  }
  if (!viewerState?.loaded || !loadErrorNotice) return nothing;
  const closeLabel = messages.close;
  return html`
    <div
      class="load-error-banner"
      role="alert"
      aria-live="assertive"
      data-testid="load-error-banner"
      style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;background:#fef2f2;color:#991b1b;border-bottom:1px solid #fecaca;font-size:13px;"
    >
      <span style="overflow-wrap:anywhere">${messages.openFileFailed}: ${loadErrorNotice}</span>
      ${
        onDismiss
          ? html`
              <button
                type="button"
                class="tool-btn"
                data-action="dismiss-load-error"
                aria-label=${closeLabel}
                @click=${onDismiss}
              >
                ${closeLabel}
              </button>
            `
          : nothing
      }
    </div>
  `;
}

export function computeLiveStatus(st: ViewerState | undefined, messages: VellumUiMessages): string {
  if (st?.loading) return messages.loadingDocument;
  if (st?.document) return `${messages.page} ${st.currentPage} of ${st.document.pageCount}`;
  return "";
}
