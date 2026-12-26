import type { VellumUiMessages } from "@vellum/core";
import { html, nothing, type TemplateResult } from "lit";

export interface WarningBannerProps {
  warnings: readonly string[] | undefined;
  expanded: boolean;
  dismissed: boolean;
  messages: VellumUiMessages;
  onToggleExpand: () => void;
  onDismiss: () => void;
}

/** Renders a compact expandable/dismissible banner for `DocumentInfo.warnings` (#677). */
export function renderDocumentWarningsBanner(
  props: WarningBannerProps,
): TemplateResult | typeof nothing {
  const warnings = props.warnings;
  const messages = props.messages.documentWarningMessages;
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
                ${warnings.map((w) => html`<li>${messages && Object.hasOwn(messages, w) ? messages[w] : w}</li>`)}
              </ul>
            `
          : nothing
      }
    </div>
  `;
}
