import { css } from "lit";

export const printBudgetStyles = css`
  dialog.print-budget-dialog,
  dialog.print-progress-dialog {
    --print-accent: var(--vellum-accent, #0e6b52);
    --print-warn: #b45309;
    --print-warn-bg: #fffbeb;
    --print-warn-border: #fcd34d;
    --print-danger: #b42318;
    --print-muted: var(--vellum-text-muted, #4b5563);
    box-sizing: border-box;
    inline-size: min(480px, calc(100vw - 32px));
    max-block-size: calc(100dvh - 32px);
    overflow: auto;
    margin: auto;
    padding: clamp(16px, 4vw, 24px);
    border: 1px solid var(--vellum-border, #d8dee9);
    border-radius: 14px;
    background: var(--vellum-surface, #ffffff);
    color: var(--vellum-text, #1f2937);
    box-shadow: 0 22px 60px rgba(0, 0, 0, 0.26);
    font-family: inherit;
    font-size: 14px;
    line-height: 1.5;
  }

  dialog.print-budget-dialog::backdrop,
  dialog.print-progress-dialog::backdrop {
    background: rgba(15, 23, 42, 0.52);
  }

  .print-budget-dialog h2,
  .print-progress-dialog h2 {
    margin: 0;
    font-size: 17px;
    line-height: 1.35;
  }

  .print-budget-summary {
    margin: 10px 0 14px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--print-warn-border);
    background: var(--print-warn-bg);
    color: var(--print-warn);
    font-size: 13px;
  }

  .print-budget-options {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .print-budget-option {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--vellum-border, #d8dee9);
    border-radius: 8px;
    cursor: pointer;
    background: var(--vellum-surface-alt, #f8fafc);
  }

  .print-budget-option.disabled {
    opacity: 0.65;
    cursor: not-allowed;
  }

  .print-budget-option input[type="radio"] {
    margin-top: 3px;
  }

  .print-budget-option-body {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
    flex: 1;
  }

  .print-budget-option-title {
    font-weight: 600;
  }

  .print-budget-option-hint {
    font-size: 12px;
    color: var(--print-muted);
  }

  .print-range-panel {
    margin-top: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .print-range-panel label {
    font-size: 12px;
    font-weight: 600;
  }

  .print-range-input {
    box-sizing: border-box;
    width: 100%;
    min-height: 36px;
    padding: 6px 10px;
    border: 1px solid var(--vellum-border, #cbd5e1);
    border-radius: 6px;
    background: var(--vellum-surface, #ffffff);
    color: var(--vellum-text, #1f2937);
    font: inherit;
  }

  .print-range-preview {
    font-size: 12px;
    color: var(--print-muted);
  }

  .print-range-error {
    font-size: 12px;
    color: var(--print-danger);
    font-weight: 600;
  }

  .print-dialog-escape {
    margin: 12px 0 0;
    font-size: 12px;
    color: var(--print-muted);
  }

  .print-dialog-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 10px;
    margin-top: 18px;
  }

  .print-dialog-actions button {
    box-sizing: border-box;
    height: auto;
    min-height: 38px;
    padding: 7px 14px;
    border-radius: 6px;
    border: 1px solid var(--vellum-border, #cbd5e1);
    background: var(--vellum-surface, #ffffff);
    color: var(--vellum-text, #1f2937);
    font: inherit;
    font-weight: 600;
    cursor: pointer;
  }

  .print-dialog-actions button[data-action="confirm-print"] {
    background: var(--print-accent);
    border-color: var(--print-accent);
    color: var(--vellum-on-accent, #ffffff);
  }

  .print-dialog-actions button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .print-progress-bar {
    width: 100%;
    height: 12px;
    margin: 12px 0 8px;
    accent-color: var(--print-accent);
  }

  .print-progress-status {
    margin: 0;
    font-size: 13px;
    color: var(--print-muted);
  }

  .print-status-notice {
    position: fixed;
    inset-block-end: 20px;
    inset-inline: 16px;
    margin-inline: auto;
    max-inline-size: min(640px, calc(100vw - 32px));
    z-index: 40;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-radius: 8px;
    border: 1px solid #fcd34d;
    background: #fffbeb;
    color: #78350f;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.16);
    font-size: 13px;
    line-height: 1.45;
  }

  .print-status-notice[data-kind="info"] {
    border-color: var(--vellum-accent, #0e6b52);
    background: var(--vellum-accent-soft, #dcefe7);
    color: var(--vellum-text, #16211d);
  }

  .print-status-notice button {
    flex-shrink: 0;
    min-height: 28px;
    padding: 4px 10px;
    border-radius: 6px;
    border: 1px solid currentColor;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }

  :host([theme="dark"]) dialog.print-budget-dialog,
  :host([theme="dark"]) dialog.print-progress-dialog {
    --print-warn: #fde68a;
    --print-warn-bg: #451a03;
    --print-warn-border: #b45309;
    --print-danger: #fda29b;
    --print-muted: #cbd5e1;
  }

  :host([theme="dark"]) .print-status-notice {
    border-color: #b45309;
    background: #451a03;
    color: #fef3c7;
  }

  :host([theme="dark"]) .print-status-notice[data-kind="info"] {
    border-color: var(--vellum-accent, #0e6b52);
    background: var(--vellum-accent-soft, #1f3a31);
    color: var(--vellum-text, #e7eeeb);
  }

  :host([theme="high-contrast"]) dialog.print-budget-dialog,
  :host([theme="high-contrast"]) dialog.print-progress-dialog,
  :host([theme="high-contrast"]) .print-status-notice {
    border: 2px solid #ffffff;
    background: #000000;
    color: #ffffff;
    box-shadow: none;
  }
`;
