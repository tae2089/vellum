import type { VellumUiMessages } from "@vellum-sdk/core";
import { html, nothing, type TemplateResult } from "lit";

export interface RecoveryBannerProps {
  draftName?: string;
  messages: VellumUiMessages;
  onRestore?: () => void;
  onDiscard?: () => void;
}

/** Renders the opt-in draft recovery prompt banner after a reload. */
export function renderRecoveryBanner(props: RecoveryBannerProps): TemplateResult | typeof nothing {
  if (!props.draftName) return nothing;
  const template =
    props.messages.draftRecoveryPrompt ?? "Unsaved draft found for “{name}”. Restore it?";
  const message = template.replace("{name}", props.draftName);
  return html`
    <div class="recovery-banner" role="status" aria-live="polite">
      <span class="recovery-banner-text">${message}</span>
      <div class="recovery-banner-actions">
        <button
          type="button"
          class="primary-btn recovery-restore-btn"
          data-action="restore-draft"
          @click=${() => props.onRestore?.()}
        >
          ${props.messages.draftRecoveryRestore ?? "Restore"}
        </button>
        <button
          type="button"
          class="recovery-discard-btn"
          data-action="discard-draft"
          @click=${() => props.onDiscard?.()}
        >
          ${props.messages.draftRecoveryDiscard ?? "Discard"}
        </button>
      </div>
    </div>
  `;
}
