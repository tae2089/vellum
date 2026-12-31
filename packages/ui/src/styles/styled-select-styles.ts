import { css } from "lit";

/** Shared accessible flex select overlay styles with safe fallbacks for standalone Shadow DOM elements. */
export const styledSelectStyles = css`
  .hwp-select-wrap {
    position: relative;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.375rem;
    height: var(--vellum-control-md, 2.25rem);
    padding: 0 0.5rem 0 0.625rem;
    border: 1px solid var(--vellum-border, #d3dbd7);
    border-radius: var(--vellum-radius-sm, 0.375rem);
    background: var(--vellum-surface, #ffffff);
    color: var(--vellum-text, #16211d);
    font: inherit;
    font-size: var(--vellum-text-sm, 0.75rem);
    font-weight: 600;
    cursor: pointer;
  }
  .hwp-select-wrap:hover:not([data-disabled]) {
    border-color: var(--vellum-accent, #0e6b52);
  }
  .hwp-select-wrap[data-disabled] {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .hwp-select-wrap:has(.hwp-select:focus-visible) {
    outline: 2px solid var(--vellum-accent, #0e6b52);
    outline-offset: -2px;
  }
  .hwp-select-label {
    display: inline-flex;
    align-items: center;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 1;
    white-space: nowrap;
  }
  .hwp-select-chevron {
    width: 0.75rem;
    height: 0.75rem;
    flex-shrink: 0;
    color: var(--vellum-text-muted, #586760);
  }
  .hwp-select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    background: var(--vellum-surface, #ffffff);
    color: var(--vellum-text, #16211d);
    opacity: 0;
    cursor: pointer;
    font: inherit;
  }
`;
