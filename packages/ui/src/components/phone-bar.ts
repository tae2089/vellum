import type { VellumUiMessages } from "@vellum/core";
import { html, nothing } from "lit";

export interface PhoneBarProps {
  messages: VellumUiMessages;
  annotating: boolean;
  canSave: boolean;
  onModeChange: (annotating: boolean) => void;
  onSave: (trigger: HTMLButtonElement) => void;
}

/** The mode switch and Save within reach of the thumb. Only a narrow view shows it. */
export function renderPhoneBar({
  messages,
  annotating,
  canSave,
  onModeChange,
  onSave,
}: PhoneBarProps) {
  const mode = (value: boolean, label: string | undefined) => html`
    <button type="button" aria-pressed=${annotating === value ? "true" : "false"}
      @click=${() => annotating !== value && onModeChange(value)}>${label}</button>
  `;
  return html`
    <div class="phone-bar" role="toolbar" aria-label=${messages.modeLabel ?? nothing}>
      <div class="segmented" role="group" aria-label=${messages.modeLabel ?? nothing}>
        ${mode(false, messages.modeView)} ${mode(true, messages.modeAnnotate)}
      </div>
      ${
        canSave
          ? html`<button type="button" class="text-btn primary-btn" data-action="phone-save"
              @click=${(event: Event) => onSave(event.currentTarget as HTMLButtonElement)}>${messages.savePdf}</button>`
          : nothing
      }
    </div>
  `;
}
