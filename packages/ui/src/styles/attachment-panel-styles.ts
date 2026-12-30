import { css } from "lit";

export const attachmentPanelStyles = css`
  :host {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    font-family: system-ui, -apple-system, sans-serif;
    background: var(--vellum-tool-surface, #ffffff);
    color: var(--vellum-tool-text, #0f172a);
    border: 1px solid var(--vellum-tool-border, #cbd5e1);
    border-radius: 8px;
    overflow: hidden;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    background: var(--vellum-tool-raised, #f8fafc);
    border-bottom: 1px solid var(--vellum-tool-divider, #e2e8f0);
    font-size: 13px;
    font-weight: 600;
  }
  .count {
    font-size: 11px;
    color: var(--vellum-tool-muted, #475569);
    background: var(--vellum-tool-chip, #e2e8f0);
    padding: 1px 6px;
    border-radius: 999px;
  }
  .content {
    flex: 1;
    overflow-y: auto;
  }
  .empty {
    padding: 16px;
    color: var(--vellum-tool-muted, #64748b);
    font-size: 12px;
    text-align: center;
  }
  .att-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-bottom: 1px solid var(--vellum-tool-divider, #f1f5f9);
  }
  .att-meta {
    min-width: 0;
    flex: 1;
  }
  .att-name {
    display: flex;
    font-size: 12px;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
  }
  .att-base {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .att-ext {
    flex-shrink: 0;
  }
  .att-sub,
  .att-desc {
    font-size: 11px;
    color: var(--vellum-tool-muted, #64748b);
  }
  .dl-btn {
    padding: 4px 8px;
    border: 1px solid var(--vellum-tool-border, #cbd5e1);
    border-radius: 5px;
    background: var(--vellum-tool-surface, #ffffff);
    color: var(--vellum-tool-text, #0f172a);
    font-size: 11px;
    cursor: pointer;
    flex-shrink: 0;
  }
  .dl-btn:hover {
    border-color: var(--vellum-accent, #0e6b52);
    color: var(--vellum-tool-accent, var(--vellum-accent, #0e6b52));
  }
`;
