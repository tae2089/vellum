import { css } from "lit";

export const actionConfirmationStyles = css`
  dialog.action-confirmation {
    --confirm-danger: var(--vellum-danger-fill, #b3372f);
    --confirm-on-danger: #ffffff;
    --confirm-hint: var(--vellum-text-muted, #586760);
    --confirm-focus: var(--vellum-accent, #0e6b52);
    box-sizing: border-box;
    inline-size: min(440px, calc(100vw - 32px));
    max-block-size: calc(100vh - 32px);
    max-block-size: calc(100dvh - 32px);
    overflow: auto;
    margin: auto;
    padding: clamp(16px, 5vw, 24px);
    border: 1px solid var(--vellum-border, #d3dbd7);
    border-radius: 14px;
    background: var(--vellum-surface, #fff);
    color: var(--vellum-text, #16211d);
    box-shadow: 0 22px 60px rgba(0, 0, 0, 0.26);
    font-family: inherit;
    font-size: 14px;
    line-height: 1.55;
    white-space: normal;
    word-break: keep-all;
    overflow-wrap: anywhere;
  }

  dialog.action-confirmation::backdrop {
    background: rgba(14, 24, 20, 0.52);
  }

  .action-confirmation h2 {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 0;
    font-size: 18px;
    line-height: 1.35;
  }

  .action-confirmation svg {
    flex: none;
    fill: none;
    stroke: var(--confirm-danger);
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 2;
  }

  .action-confirmation p {
    margin: 14px 0 0;
  }

  .action-confirmation #confirm-escape {
    margin-block-start: 6px;
    font-size: 13px;
    color: var(--confirm-hint);
  }

  .action-confirmation .confirm-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 12px;
    margin-block-start: 24px;
  }

  .action-confirmation .remaining-redaction-list {
    list-style: none;
    margin: 12px 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }

  .action-confirmation .remaining-redaction-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .action-confirmation button {
    box-sizing: border-box;
    height: auto;
    min-height: 44px;
    min-width: min(88px, 100%);
    max-width: 100%;
    padding: 9px 16px;
    font: inherit;
    font-weight: 600;
    white-space: normal;
    color: var(--vellum-text, #16211d);
    background: var(--vellum-surface, #fff);
    border: 1px solid var(--confirm-hint);
    border-radius: 6px;
    cursor: pointer;
  }

  .action-confirmation button[data-action="confirm"],
  .action-confirmation button[data-action="confirm"]:hover {
    color: var(--confirm-on-danger);
    background: var(--confirm-danger);
    border-color: var(--confirm-danger);
  }

  .action-confirmation button:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  .action-confirmation button:focus {
    outline: 3px solid var(--confirm-focus);
    outline-offset: 3px;
  }

  :host([theme="dark"]) .action-confirmation {
    --confirm-danger: #fda29b;
    --confirm-on-danger: #34100d;
    --confirm-hint: #cbd5e1;
  }

  :host([theme="high-contrast"]) .action-confirmation {
    --confirm-danger: #ffffff;
    --confirm-on-danger: #000000;
    --confirm-hint: #ffffff;
    --confirm-focus: #ffff00;
    border-width: 2px;
    box-shadow: none;
  }

  @media (max-width: 400px) {
    .action-confirmation button {
      width: 100%;
    }
  }

  @media (forced-colors: active) {
    dialog.action-confirmation {
      background: Canvas;
      color: CanvasText;
      border: 2px solid CanvasText;
      box-shadow: none;
    }
    .action-confirmation svg {
      stroke: CanvasText;
    }
    .action-confirmation #confirm-escape {
      color: CanvasText;
    }
    .action-confirmation button,
    .action-confirmation button[data-action="confirm"] {
      color: ButtonText;
      background: ButtonFace;
      border-color: ButtonText;
    }
    :host .action-confirmation button:focus,
    :host([theme="high-contrast"]) .action-confirmation button:focus-visible {
      outline: 3px solid Highlight;
      outline-offset: 3px;
    }
  }
`;
