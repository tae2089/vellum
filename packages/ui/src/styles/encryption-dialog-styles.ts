import { css } from "lit";

export const encryptionDialogStyles = css`
  :host {
    display: block;
    font-family: system-ui, -apple-system, sans-serif;
  }
  .card {
    border: 1px solid var(--vellum-tool-border, #d1d5db);
    border-radius: 0.625rem;
    background: var(--vellum-tool-surface, #ffffff);
    color: var(--vellum-tool-text, #111827);
    padding: var(--vellum-space-4, 1rem);
    max-width: 22.5rem;
    box-shadow: 0 0.5rem 1.5rem rgba(15, 23, 42, 0.08);
  }
  h3 {
    margin: 0 0 0.75rem;
    font-size: 0.9375rem;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--vellum-space-1, 0.25rem);
    margin-bottom: 0.625rem;
    font-size: var(--vellum-text-md, 0.8125rem);
  }
  input[type="password"] {
    padding: 0.375rem 0.5rem;
    border: 1px solid var(--vellum-tool-border, #cbd5e1);
    border-radius: var(--vellum-radius-sm, 0.375rem);
    font-size: var(--vellum-text-md, 0.8125rem);
    background: var(--vellum-tool-surface, #ffffff);
  }
  .dialog-select-wrap {
    width: 100%;
    font-weight: 400;
  }
  .perms {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 0.375rem;
    margin: 0.625rem 0 0.875rem;
    font-size: var(--vellum-text-sm, 0.75rem);
  }
  label.perm {
    display: flex;
    align-items: center;
    gap: 0.375rem;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--vellum-space-2, 0.5rem);
  }
  button {
    padding: 0.375rem 0.75rem;
    border-radius: var(--vellum-radius-sm, 0.375rem);
    border: 1px solid var(--vellum-tool-border, #cbd5e1);
    background: var(--vellum-tool-raised, #f8fafc);
    cursor: pointer;
    font-size: var(--vellum-text-md, 0.8125rem);
  }
  :focus-visible {
    outline: 3px solid var(--vellum-accent, #0e6b52);
    outline-offset: 2px;
  }
  input[aria-invalid="true"] {
    border-color: #b91c1c;
  }
  [role="alert"] {
    font-size: var(--vellum-text-md, 0.8125rem);
    margin-bottom: var(--vellum-space-2, 0.5rem);
    color: var(--vellum-tool-err-text, #b91c1c);
  }
  .hint {
    color: var(--vellum-tool-muted, #475569);
    font-size: var(--vellum-text-sm, 0.75rem);
    margin: 0 0 0.625rem;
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
