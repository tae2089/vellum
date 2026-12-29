import { css } from "lit";

export const toolsHubStyles = css`
    :host {
      display: inline-block;
      position: relative;
      font-family: system-ui, -apple-system, sans-serif;
    }
    /* Inside a viewer the hub is a panel beside the page, and the More menu picks the tool. */
    :host([docked]) .hub-drawer {
      position: static;
      display: flex;
      flex-direction: column;
      flex: 1;
      width: auto;
      min-height: 0;
      max-height: none;
      padding: 0;
      overflow: hidden;
      border: 0;
      border-radius: 0;
      box-shadow: none;
      font-size: var(--vellum-text-md, 13px);
    }
    :host([docked]) .hub-header {
      flex-shrink: 0;
      margin: 0;
      padding: var(--vellum-space-2, 8px) var(--vellum-space-2, 8px) var(--vellum-space-2, 8px)
        var(--vellum-space-4, 16px);
    }
    :host([docked]) .hub-header strong { font-size: var(--vellum-text-lg, 14px); }
    :host([docked]) .hub-close {
      height: var(--vellum-control-md, 36px);
      padding: 0 var(--vellum-space-2, 8px);
      border-color: transparent;
      background: transparent;
      color: inherit;
      font-size: var(--vellum-text-md, 13px);
    }
    :host([docked]) [role="tabpanel"], :host([docked]) .hub-content {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 0 var(--vellum-space-4, 16px) var(--vellum-space-4, 16px);
    }
    .hub-trigger {
      height: var(--vellum-control-md, 36px);
      padding: 0 var(--vellum-space-3, 12px);
      border-radius: var(--vellum-radius-md, 8px);
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f8fafc);
      color: var(--vellum-tool-text, #0f172a);
      font-size: var(--vellum-text-md, 13px);
      font-weight: 600;
      cursor: pointer;
    }
    .hub-trigger[aria-expanded="true"] {
      background: var(--vellum-tool-info-bg, var(--vellum-accent-soft, #dcefe7));
      border-color: var(--vellum-accent, #0e6b52);
      color: var(--vellum-tool-accent, var(--vellum-accent, #0e6b52));
    }
    .hub-drawer {
      position: fixed;
      box-sizing:border-box;
      top: 52px;
      right: 12px;
      width: min(400px, calc(100vw - 24px));
      max-height: calc(100vh - 68px);
      overflow-y: auto;
      z-index: 50;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      border-radius: 10px;
      background: var(--vellum-tool-surface, #ffffff);
      color: var(--vellum-tool-text, #0f172a);
      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
      padding: 12px;
    }
    .hub-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 10px;
    }
    .hub-header strong {
      font-size: 13px;
    }
    .hub-tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-bottom: 12px;
      border-bottom: 1px solid var(--vellum-tool-divider, #e2e8f0);
      padding-bottom: 8px;
    }
    .hub-tab {
      padding: 4px 8px;
      border-radius: 6px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f8fafc);
      color: var(--vellum-tool-muted, #334155);
      font-size: 12px;
      cursor: pointer;
    }
    .hub-tab[aria-selected="true"] {
      background: var(--vellum-accent, #0e6b52);
      border-color: var(--vellum-accent, #0e6b52);
      color: var(--vellum-on-accent, #ffffff);
    }
    .hub-security {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .hub-close {
      padding: 3px 8px;
      border-radius: 6px;
      border: 1px solid var(--vellum-tool-border, #cbd5e1);
      background: var(--vellum-tool-raised, #f8fafc);
      font-size: 12px;
      cursor: pointer;
    }
    .hub-unavailable {
      margin-bottom: 8px;
      padding: 8px 10px;
      border-radius: 6px;
      border: 1px solid var(--vellum-tool-warn-border, #fde68a);
      background: var(--vellum-tool-warn-bg, #fffbeb);
      color: var(--vellum-tool-warn-text, #92400e);
      font-size: 12px;
    }
    .hub-status {
      padding: 6px 10px;
      border-radius: 6px;
      font-size: 12px;
    }
    .hub-status.ok {
      border: 1px solid var(--vellum-tool-ok-border, #bbf7d0);
      background: var(--vellum-tool-ok-bg, #f0fdf4);
      color: var(--vellum-tool-ok-text, #166534);
    }
    .hub-status.err {
      border: 1px solid var(--vellum-tool-err-border, #fecaca);
      background: var(--vellum-tool-err-bg, #fef2f2);
      color: var(--vellum-tool-err-text, #991b1b);
    }
  `;
