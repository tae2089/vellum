import { css } from "lit";

export const workspaceStyles = css`
  :host {
    container: workspace / inline-size;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 480px;
    font-family: system-ui, -apple-system, sans-serif;
    background: var(--vellum-workspace-bg, #e2e8e5);
    color: var(--vellum-workspace-fg, #16211d);
  }
  :host([theme="dark"]) {
    --vellum-accent: #62cda8;
    --vellum-on-accent: #08241b;
    --vellum-workspace-bg: #0e1412;
    --vellum-workspace-fg: #e7eeeb;
    --vellum-tab-bg: #0e1412;
    --vellum-tab-active-bg: #19211e;
    --vellum-tab-border: #2d3834;
  }
  .tab-bar {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 8px;
    background: var(--vellum-tab-bg, #cfd9d4);
    border-bottom: 1px solid var(--vellum-tab-border, #d3dbd7);
    overflow-x: auto;
    flex-shrink: 0;
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
  }
  @container workspace (max-width: 768px) {
    .tab-bar { flex-wrap: wrap; }
    .tabs { flex: 1 0 100%; }
    .tabs .tab { padding-inline: 6px; }
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 10px;
    border-radius: 6px 6px 0 0;
    border: 1px solid transparent;
    background: transparent;
    color: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .tab.active {
    background: var(--vellum-tab-active-bg, #ffffff);
    border-color: var(--vellum-tab-border, #d3dbd7);
    font-weight: 600;
  }
  .tab-close {
    border: none;
    background: transparent;
    color: inherit;
    opacity: 0.65;
    cursor: pointer;
    padding: 0 2px;
    font-size: 13px;
    line-height: 1;
  }
  .tab-close:hover {
    opacity: 1;
  }
  .ws-btn {
    padding: 5px 10px;
    border: 1px solid var(--vellum-tab-border, #d3dbd7);
    border-radius: 6px;
    background: var(--vellum-tab-active-bg, #ffffff);
    color: inherit;
    font-size: 12px;
    cursor: pointer;
    white-space: nowrap;
  }
  .ws-btn.active {
    background: var(--vellum-accent, #0e6b52);
    border-color: var(--vellum-accent, #0e6b52);
    color: var(--vellum-on-accent, #ffffff);
  }
  .workspace-notice {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    background: #fffbeb;
    color: #78350f;
    border-bottom: 1px solid #fcd34d;
    font-size: 13px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  :host([theme="dark"]) .workspace-notice {
    background: #422006;
    color: #fef3c7;
    border-color: #92400e;
  }
  .workspace-notice strong {
    max-width: 25%;
    flex-shrink: 0;
  }
  .workspace-notice button {
    margin-left: auto;
    font-size: 16px;
    line-height: 1;
  }
  .panes {
    flex: 1;
    display: grid;
    grid-template-columns: 1fr;
    gap: 4px;
    min-height: 0;
  }
  .panes.split {
    grid-template-columns: 1fr 1fr;
  }
  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border: 1px solid var(--vellum-tab-border, #d3dbd7);
    background: var(--vellum-tab-active-bg, #ffffff);
  }
  .pane-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    box-sizing: border-box;
    height: 32px;
    padding: 0 10px;
    font-size: 12px;
    border-bottom: 1px solid var(--vellum-tab-border, #d3dbd7);
    background: var(--vellum-tab-bg, #cfd9d4);
  }
  .pane vellum-viewer {
    flex: 1;
    min-height: 0;
  }
  select {
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    border: 1px solid var(--vellum-tab-border, #d3dbd7);
    background: var(--vellum-tab-active-bg, #ffffff);
    color: inherit;
  }
`;
