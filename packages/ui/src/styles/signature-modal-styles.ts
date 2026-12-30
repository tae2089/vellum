import { css } from "lit";

export const signatureModalStyles = css`
    .signature-backdrop {
      position: fixed;
      inset: 0 0 var(--vellum-keyboard-cover, 0px);
      z-index: 1000;
      display: flex;
      align-items: center;
      justify-content: center;
      background: rgba(14, 24, 20, 0.48);
    }

    .signature-dialog {
      width: 468px;
      max-width: calc(100vw - 32px);
      padding: var(--vellum-space-4, 16px);
      border-radius: calc(var(--vellum-radius-lg, 12px) + 4px);
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
      box-shadow: 0 20px 50px rgba(15, 23, 42, 0.25);
      display: flex;
      flex-direction: column;
      gap: 12px;
      font-family: inherit;
    }

    .signature-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: calc(var(--vellum-text-lg, 14px) * 1.3);
      font-weight: 600;
    }

    .signature-hint {
      margin: 0;
      font-size: var(--vellum-text-md, 13px);
      color: var(--vellum-text-muted, #586760);
    }

    .signature-canvas {
      width: 100%;
      height: 200px;
      border-radius: 8px;
      border: 1px dashed var(--vellum-border, #cbd5e1);
      background: #ffffff;
      cursor: crosshair;
      touch-action: none;
    }

    .signature-actions {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .btn-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    button {
      height: var(--vellum-control-md, 36px);
      padding: 0 var(--vellum-space-3, 12px);
      border-radius: var(--vellum-radius-md, 8px);
      border: 1px solid var(--vellum-border, #d3dbd7);
      background: var(--vellum-surface, #ffffff);
      color: var(--vellum-text, #16211d);
      font-size: var(--vellum-text-md, 13px);
      cursor: pointer;
    }

    button.primary {
      border-color: var(--vellum-accent, #0e6b52);
      background: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
      font-weight: 600;
    }

    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    input[type="file"] {
      display: none;
    }

    .signature-error {
      margin: 0;
      font-size: var(--vellum-text-md, 13px);
      color: var(--vellum-danger, #b3372f);
    }
  `;
