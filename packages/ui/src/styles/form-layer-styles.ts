import { css } from "lit";

export const formLayerStyles = css`
  .page-slot {
    container-type: size;
  }

  .form-layer {
    display: var(--vellum-forms-display, block);
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 3;
    transform-origin: center center;
  }

  .form-layer[data-rotation="90"] {
    inset: 50% auto auto 50%;
    width: 100cqh;
    height: 100cqw;
    transform: translate(-50%, -50%) rotate(90deg);
  }

  .form-layer[data-rotation="180"] {
    inset: 0;
    width: 100%;
    height: 100%;
    transform: rotate(180deg);
  }

  .form-layer[data-rotation="270"] {
    inset: 50% auto auto 50%;
    width: 100cqh;
    height: 100cqw;
    transform: translate(-50%, -50%) rotate(270deg);
  }

  .form-field-input,
  .form-field-checkbox,
  .form-field-select {
    position: absolute;
    box-sizing: border-box;
    pointer-events: auto;
    margin: 0;
    font-family: inherit;
    font-size: 12px;
    border: 1px solid rgba(37, 99, 235, 0.6);
    background: rgba(239, 246, 255, 0.72);
    color: #111827;
  }

  .form-field-input:disabled,
  .form-field-select:disabled {
    cursor: not-allowed;
  }

  .form-field-masked,
  .form-field-masked-control {
    position: absolute;
    box-sizing: border-box;
    pointer-events: auto;
    margin: 0;
    font-family: inherit;
    font-size: 12px;
    border: 1px solid #64748b;
    background: #e2e8f0;
    color: #334155;
    cursor: not-allowed;
    user-select: none;
  }

  .form-field-masked-check {
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    line-height: 1;
    border-radius: 3px;
  }

  .form-field-masked-check[data-field-type="radio"] {
    border-radius: 999px;
  }

  .form-field-signature {
    position: absolute;
    box-sizing: border-box;
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    padding: 2px 6px;
    overflow: hidden;
    text-align: center;
    border: 1.5px dashed #b45309;
    border-radius: 3px;
    background: rgba(254, 243, 199, 0.92);
    color: #78350f;
    font-family: inherit;
    line-height: 1.15;
    cursor: default;
  }

  .form-field-signature[data-signature-status="signed"] {
    border-style: solid;
    border-color: #15803d;
    background: rgba(220, 252, 231, 0.92);
    color: #14532d;
  }

  .form-field-signature[data-masked="true"] {
    border-style: solid;
    border-color: #64748b;
    background: #e2e8f0;
    color: #334155;
    cursor: not-allowed;
  }

  .form-field-signature:focus-visible {
    outline: 2px solid var(--vellum-accent);
    outline-offset: 1px;
  }

  .form-field-signature-label {
    font-size: 11px;
    font-weight: 700;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .form-field-signature-note {
    font-size: 9px;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    opacity: 0.9;
  }

  .form-mask-notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 6px 12px;
    border-bottom: 1px solid #d97706;
    background: #fef3c7;
    color: #78350f;
    font-size: 12px;
    line-height: 1.35;
    flex-shrink: 0;
  }

  .form-mask-notice-btn {
    flex-shrink: 0;
    padding: 2px 8px;
    border: 1px solid #b45309;
    border-radius: 4px;
    background: #ffffff;
    color: #78350f;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .form-mask-notice-btn:hover {
    background: #fde68a;
  }

  :host([theme="dark"]) .form-field-masked,
  :host([theme="dark"]) .form-field-masked-control,
  :host([theme="dark"]) .form-field-signature[data-masked="true"] {
    border-color: #64748b;
    background: #334155;
    color: #e2e8f0;
  }

  :host([theme="dark"]) .form-mask-notice {
    border-bottom-color: #92400e;
    background: #451a03;
    color: #fef3c7;
  }

  :host([theme="dark"]) .form-mask-notice-btn {
    border-color: #f59e0b;
    background: #78350f;
    color: #fef3c7;
  }

  :host([theme="high-contrast"]) .form-field-masked,
  :host([theme="high-contrast"]) .form-field-masked-control,
  :host([theme="high-contrast"]) .form-field-signature[data-masked="true"] {
    border: 2px solid #ffff00;
    background: #000000;
    color: #ffff00;
  }

  :host([theme="high-contrast"]) .form-mask-notice {
    border-bottom: 2px solid #ffff00;
    background: #000000;
    color: #ffff00;
  }

  :host([theme="high-contrast"]) .form-mask-notice-btn {
    border: 2px solid #ffff00;
    background: #000000;
    color: #ffff00;
  }
`;
