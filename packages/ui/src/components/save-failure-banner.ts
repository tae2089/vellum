import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";

export interface SaveFailureNotice {
  onRetry: () => void;
  onDismiss: () => void;
}

/** Stays until the reader closes it or saves again, because their edits exist only here (#4625). */
export function renderSaveFailureBanner(
  notice: SaveFailureNotice | undefined,
  messages: VellumUiMessages,
): TemplateResult | typeof nothing {
  if (!notice) return nothing;
  return html`
    <div
      class="load-error-banner save-failure-banner"
      role="alert"
      data-testid="save-failure-banner"
    >
      <span>${messages.saveFailedNotice}</span>
      <button type="button" class="save-again" data-action="save-again" @click=${notice.onRetry}>
        ${messages.saveAgain}
      </button>
      <button
        type="button"
        class="tool-btn"
        data-action="dismiss-save-failure"
        aria-label=${messages.close}
        title=${messages.close}
        @click=${notice.onDismiss}
      >
        ✕
      </button>
    </div>
  `;
}
