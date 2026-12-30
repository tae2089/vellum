import type { VellumLocale, VellumUiMessages, ViewerState } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";
import type { ViewerShellProps } from "./viewer-shell.js";

const FORMAT_LABELS: ReadonlyArray<[pattern: RegExp, label: string]> = [
  [/\.pdf\b|application\/pdf/i, "PDF"],
  [/\.docx\b|wordprocessingml/i, "DOCX"],
  [/\.xlsx\b|spreadsheetml/i, "XLSX"],
  [/\.pptx\b|presentationml/i, "PPTX"],
  [/\.hwpx?\b|\.hml\b|haansofthwp/i, "HWP"],
  [/\.png\b|image\/png/i, "PNG"],
  [/\.jpe?g\b|image\/jpeg/i, "JPG"],
  [/\.webp\b|image\/webp/i, "WebP"],
  [/\.gif\b|image\/gif/i, "GIF"],
  [/\.bmp\b|image\/bmp/i, "BMP"],
  [/\.svgz?\b|image\/svg/i, "SVG"],
  [/\.tiff?\b|image\/tiff/i, "TIFF"],
  [/\.dcm\b|\.dicom\b|application\/dicom/i, "DICOM"],
  [/\.dxf\b/i, "DXF"],
  [/\.eml\b|\.msg\b|message\/rfc822/i, "EML/MSG"],
  [/\.(?:md|markdown|txt)\b|text\/(?:markdown|plain)/i, "TXT/MD"],
  [/\.html?\b|text\/html/i, "HTML"],
  [/\.(?:glb|gltf|obj|stl|ply)\b|model\//i, "3D"],
  [/\.(?:mp3|wav|ogg|m4a|flac)\b|audio\//i, "Audio"],
  [/\.(?:mp4|webm|mov)\b|video\//i, "Video"],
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
  const tpl =
    messages.emptyDropFormatsHint ??
    (locale === "ko"
      ? "{formats} 파일을 여기에 놓거나 파일 열기를 클릭하세요."
      : "Drop a {formats} file here, or click Open File.");
  return tpl.replace("{formats}", joined);
}

/**
 * Renders a dismissible alert banner when opening another file fails while a document
 * is already open (#1345).
 */
export function renderLoadErrorBanner({
  viewerState,
  loadErrorNotice,
  loadErrorTitle,
  renderInterruption,
  messages,
  onDismissLoadError: onDismiss,
}: Pick<
  ViewerShellProps,
  | "viewerState"
  | "loadErrorNotice"
  | "loadErrorTitle"
  | "renderInterruption"
  | "messages"
  | "onDismissLoadError"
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
    >
      <span>${loadErrorTitle ?? messages.openFileFailed}: ${loadErrorNotice}</span>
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
  if (st?.document)
    return messages.pageAnnouncement
      .replace("{current}", String(st.currentPage))
      .replace("{total}", String(st.document.pageCount))
      .replace("{page}", messages.page);
  return "";
}
