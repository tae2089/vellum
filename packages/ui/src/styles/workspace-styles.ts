import { css } from "lit";
import { styledSelectStyles } from "./styled-select-styles.js";

export const workspaceStyles = css`
  :host {
    container: workspace / inline-size;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 30rem;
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
    gap: var(--vellum-space-1, 0.25rem);
    padding: 0.375rem 0.5rem;
    background: var(--vellum-tab-bg, #cfd9d4);
    border-bottom: 1px solid var(--vellum-tab-border, #d3dbd7);
    overflow-x: auto;
    flex-shrink: 0;
  }
  .tabs {
    display: flex;
    align-items: center;
    gap: var(--vellum-space-1, 0.25rem);
    flex: 1;
    min-width: 0;
    overflow-x: auto;
  }
  @container workspace (max-width: 768px) {
    .tab-bar { flex-wrap: wrap; }
    .tabs { flex: 1 0 100%; }
    .tabs .tab { padding-inline: 0.375rem; }
  }
  .tab {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.3125rem 0.625rem;
    border-radius: 0.375rem 0.375rem 0 0;
    border: 1px solid transparent;
    background: transparent;
    color: inherit;
    font-size: var(--vellum-text-sm, 0.75rem);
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
    padding: 0 0.125rem;
    font-size: var(--vellum-text-md, 0.8125rem);
    line-height: 1;
  }
  .tab-close:hover {
    opacity: 1;
  }
  .ws-btn {
    padding: 0.3125rem 0.625rem;
    border: 1px solid var(--vellum-tab-border, #d3dbd7);
    border-radius: var(--vellum-radius-sm, 0.375rem);
    background: var(--vellum-tab-active-bg, #ffffff);
    color: inherit;
    font-size: var(--vellum-text-sm, 0.75rem);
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
    gap: var(--vellum-space-3, 0.75rem);
    padding: 0.625rem 0.875rem;
    background: #fffbeb;
    color: #78350f;
    border-bottom: 1px solid #fcd34d;
    font-size: var(--vellum-text-md, 0.8125rem);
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
    font-size: 1rem;
    line-height: 1;
  }
  .panes {
    flex: 1;
    display: grid;
    grid-template-columns: 1fr;
    gap: var(--vellum-space-1, 0.25rem);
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
    height: 2rem;
    padding: 0 0.625rem;
    font-size: var(--vellum-text-sm, 0.75rem);
    border-bottom: 1px solid var(--vellum-tab-border, #d3dbd7);
    background: var(--vellum-tab-bg, #cfd9d4);
  }
  .pane vellum-viewer {
    flex: 1;
    min-height: 0;
  }
  ${styledSelectStyles}
  .workspace-select-wrap {
    height: 1.75rem;
    max-width: 14rem;
    --vellum-surface: var(--vellum-tab-active-bg, #ffffff);
    --vellum-border: var(--vellum-tab-border, #d3dbd7);
    --vellum-text: var(--vellum-workspace-fg, #16211d);
  }
`;
