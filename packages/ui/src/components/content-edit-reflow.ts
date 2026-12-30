import { getMessages, reflowParagraphLines, type VellumLocale } from "@vellum-sdk/core";
import { html, type TemplateResult } from "lit";

/** Renders live multi-line paragraph reflow preview using `@vellum-sdk/core`'s `reflowParagraphLines`. */
export function renderReflowPreview(
  draftText: string,
  maxWidthPts = 240,
  locale: VellumLocale = "en",
): TemplateResult {
  const lines = reflowParagraphLines(draftText, Math.max(48, maxWidthPts), 12);
  const label = getMessages(locale).ui.reflowPreviewLines;
  return html`
    <div
      data-reflow-preview
      style="padding:6px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;font-size:11px;line-height:1.45;"
    >
      <div style="font-weight:700;color:#2563eb;margin-bottom:4px;">
        ${label}: ${lines.length}
      </div>
      ${lines.map((line) => html`<div style="white-space:pre-wrap;color:#0f172a;">${line}</div>`)}
    </div>
  `;
}
