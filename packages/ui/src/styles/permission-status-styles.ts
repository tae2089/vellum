import { css } from "lit";

export const permissionStatusStyles = css`
  .permission-menu {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .permission-menu > summary {
    list-style: none;
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }

  .permission-menu > summary::-webkit-details-marker {
    display: none;
  }

  .permission-badge.ok {
    background: #dcfce7;
    border-color: #22c55e;
    color: #14532d;
  }

  .permission-badge.neutral {
    background: var(--vellum-surface-alt, #f1f5f9);
    border-color: var(--vellum-border, #94a3b8);
    color: var(--vellum-text, #334155);
  }

  .permission-badge.warn {
    background: #fef3c7;
    border-color: #f59e0b;
    color: #92400e;
  }

  .permission-popover {
    position: fixed;
    z-index: 60;
    margin-top: 6px;
    width: 296px;
    max-width: min(320px, calc(100vw - 16px));
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--vellum-border, #cbd5e1);
    background: var(--vellum-surface, #ffffff);
    color: var(--vellum-text, #0f172a);
    box-shadow: 0 10px 28px rgba(15, 23, 42, 0.16);
    font-size: 12px;
    line-height: 1.45;
    white-space: normal;
  }

  .permission-popover-title {
    font-weight: 700;
    margin-bottom: 4px;
  }

  .permission-popover-desc {
    margin: 0 0 8px;
    color: var(--vellum-text-muted, #475569);
    font-size: 11px;
  }

  .permission-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }

  .permission-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--vellum-border, #e2e8f0);
    font-size: 11px;
  }

  .permission-item.allowed {
    background: #f0fdf4;
    border-color: #bbf7d0;
    color: #166534;
  }

  .permission-item.restricted {
    background: #fef2f2;
    border-color: #fecaca;
    color: #991b1b;
  }

  .permission-item-state {
    font-weight: 600;
  }

  .permission-note {
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid var(--vellum-border, #e2e8f0);
    color: var(--vellum-text-muted, #64748b);
    font-size: 11px;
  }

  :host([theme="high-contrast"]) .permission-badge.ok,
  :host([theme="high-contrast"]) .permission-badge.warn,
  :host([theme="high-contrast"]) .permission-badge.neutral {
    border-width: 2px;
    font-weight: 700;
  }
`;
