import { formatOfficeWarning, formatPdfFontWarning, type VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";

export interface WarningBannerProps {
  warnings: readonly string[] | undefined;
  expanded: boolean;
  dismissed: boolean;
  messages: VellumUiMessages;
  onToggleExpand: () => void;
  onDismiss: () => void;
}

function warningText(warning: string, messages: VellumUiMessages): string {
  const translations = messages.documentWarningMessages;
  if (translations && Object.hasOwn(translations, warning)) return translations[warning];
  return (
    formatOfficeWarning(warning, messages) ?? formatPdfFontWarning(warning, messages) ?? warning
  );
}

// A missing face can leave visible blanks. Surface the first affected face
// immediately while keeping the full list behind the existing disclosure.
function fontPreview(warnings: readonly string[], messages: VellumUiMessages) {
  for (const warning of warnings) {
    const text = formatPdfFontWarning(warning, messages);
    if (text)
      return html`<div class="doc-warnings-font" data-testid="pdf-font-warning">${text}</div>`;
  }
  return nothing;
}

/** Renders a compact expandable/dismissible banner for `DocumentInfo.warnings` (#677). */
export function renderDocumentWarningsBanner(
  props: WarningBannerProps,
): TemplateResult | typeof nothing {
  const warnings = props.warnings;
  if (!warnings || warnings.length === 0 || props.dismissed) return nothing;
  return html`
    <div
      class="doc-warnings-banner"
      data-testid="document-warnings-banner"
      role="status"
      aria-live="polite"
    >
      <div class="doc-warnings-row">
        <span class="doc-warnings-summary">
          ⚠ ${props.messages.documentWarningsTitle} (${warnings.length})
        </span>
        <div class="doc-warnings-actions">
          <button
            type="button"
            class="doc-warnings-toggle"
            data-testid="document-warnings-toggle"
            aria-expanded=${props.expanded ? "true" : "false"}
            @click=${props.onToggleExpand}
          >
            ${props.expanded ? props.messages.documentWarningsHide : props.messages.documentWarningsShow}
          </button>
          <button
            type="button"
            class="doc-warnings-dismiss"
            data-testid="document-warnings-dismiss"
            aria-label=${props.messages.close}
            @click=${props.onDismiss}
          >
            ×
          </button>
        </div>
      </div>
      ${
        props.expanded
          ? html`
              <ul class="doc-warnings-list" data-testid="document-warnings-list">
                ${warnings.map((w) => html`<li>${warningText(w, props.messages)}</li>`)}
              </ul>
            `
          : fontPreview(warnings, props.messages)
      }
    </div>
  `;
}
