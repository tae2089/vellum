import { css } from "lit";
import { styledSelectStyles } from "./styled-select-styles.js";

export const hwpEditorStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    border: 1px solid #cbd5e1;
    border-radius: var(--vellum-radius-md, 0.5rem);
    overflow: hidden;
    font-family: system-ui, -apple-system, sans-serif;
    background: #fff;
    color: #0f172a;
  }
  .toolbar,
  .export-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    padding: 0.5rem 0.625rem;
    background: #f8fafc;
    border-bottom: 1px solid #e2e8f0;
    align-items: center;
  }
  .export-bar {
    background: #f1f5f9;
  }
  .toolbar button,
  .export-bar button {
    padding: 0.25rem 0.5625rem;
    border: 1px solid #cbd5e1;
    background: #fff;
    border-radius: 0.3125rem;
    font-size: var(--vellum-text-sm, 0.75rem);
    cursor: pointer;
    color: #0f172a;
  }
  .toolbar button:hover,
  .export-bar button:hover {
    background: #eff6ff;
    border-color: #3b82f6;
  }
  .toolbar button.apply-btn {
    background: #2563eb;
    color: #fff;
    border-color: #1d4ed8;
    font-weight: 600;
  }
  .toolbar button.apply-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .export-bar input {
    padding: 0.25rem 0.5rem;
    border: 1px solid #cbd5e1;
    border-radius: 0.3125rem;
    font-size: var(--vellum-text-sm, 0.75rem);
    background: #fff;
    color: #0f172a;
  }
  ${styledSelectStyles}
  .editor-select-wrap {
    height: 2rem;
  }
  .export-bar input:disabled {
    background: #e2e8f0;
    color: #64748b;
    cursor: not-allowed;
  }
  .export-bar input[aria-invalid="true"] {
    border-color: #dc2626;
    outline-color: #dc2626;
  }
  .banner,
  .encryption-notice,
  .encryption-status {
    padding: 0.5rem 0.625rem;
    font-size: var(--vellum-text-md, 0.8125rem);
    line-height: 1.5;
    overflow-wrap: anywhere;
    border-bottom: 1px solid #fde68a;
    background: #fef3c7;
    color: #92400e;
  }
  .banner.error-banner {
    background: #fef2f2;
    color: #991b1b;
    border-color: #fecaca;
  }
  .banner[role="status"],
  .encryption-status[role="status"] {
    background: #eff6ff;
    color: #1e40af;
    border-color: #bfdbfe;
  }
  .encryption-status.encrypted {
    background: #ecfdf5;
    color: #065f46;
    border-color: #a7f3d0;
  }
  .format-label {
    display: inline-flex;
    align-items: center;
    gap: 0.3125rem;
    font-size: var(--vellum-text-sm, 0.75rem);
    font-weight: 500;
    color: #334155;
  }
  .canvas-area {
    padding: 0.75rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  textarea {
    width: 100%;
    min-height: 7.5rem;
    box-sizing: border-box;
    padding: 0.5rem;
    border: 1px solid #cbd5e1;
    border-radius: var(--vellum-radius-sm, 0.375rem);
    font-size: var(--vellum-text-md, 0.8125rem);
    line-height: 1.5;
  }
`;
