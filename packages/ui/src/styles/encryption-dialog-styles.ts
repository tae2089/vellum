import { css } from "lit";

export const encryptionDialogStyles = css`
  :host {
    display: block;
    font-family: system-ui, -apple-system, sans-serif;
  }
  .card {
    border: 1px solid var(--vellum-tool-border, #d1d5db);
    border-radius: 10px;
    background: var(--vellum-tool-surface, #ffffff);
    color: var(--vellum-tool-text, #111827);
    padding: 16px;
    max-width: 360px;
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
  }
  h3 {
    margin: 0 0 12px;
    font-size: 15px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 10px;
    font-size: 13px;
  }
  input[type="password"],
  select {
    padding: 6px 8px;
    border: 1px solid var(--vellum-tool-border, #cbd5e1);
    border-radius: 6px;
    font-size: 13px;
    background: var(--vellum-tool-surface, #ffffff);
  }
  .perms {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    margin: 10px 0 14px;
    font-size: 12px;
  }
  label.perm {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
  button {
    padding: 6px 12px;
    border-radius: 6px;
    border: 1px solid var(--vellum-tool-border, #cbd5e1);
    background: var(--vellum-tool-raised, #f8fafc);
    cursor: pointer;
    font-size: 13px;
  }
  :focus-visible {
    outline: 3px solid var(--vellum-accent, #0e6b52);
    outline-offset: 2px;
  }
  input[aria-invalid="true"] {
    border-color: #b91c1c;
  }
  [role="alert"] {
    font-size: 13px;
    margin-bottom: 8px;
    color: var(--vellum-tool-err-text, #b91c1c);
  }
  .hint {
    color: var(--vellum-tool-muted, #475569);
    font-size: 12px;
    margin: 0 0 10px;
  }
  @media (forced-colors: active) {
    :focus-visible {
      outline-color: Highlight;
    }
  }
  button.primary {
    background: var(--vellum-accent, #0e6b52);
    border-color: var(--vellum-accent, #0e6b52);
    color: var(--vellum-on-accent, #ffffff);
  }
`;
