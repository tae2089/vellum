import { css } from "lit";

export const viewerStyles = css`
  :host {
    --vellum-bg: #eef1f5;
    --vellum-surface: #ffffff;
    --vellum-surface-alt: #f7f9fc;
    --vellum-border: #d8dee9;
    --vellum-text: #1f2937;
    --vellum-text-muted: #6b7280;
    --vellum-accent: #2563eb;
    --vellum-shadow: 0 4px 16px rgba(15, 23, 42, 0.12);

    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 480px;
    background: var(--vellum-bg);
    color: var(--vellum-text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    box-sizing: border-box;
    overflow: hidden;
    overflow: clip;
  }

  :host([theme="dark"]) {
    --vellum-bg: #111827;
    --vellum-surface: #1f2937;
    --vellum-surface-alt: #182230;
    --vellum-border: #374151;
    --vellum-text: #f3f4f6;
    --vellum-text-muted: #9ca3af;
    --vellum-accent: #60a5fa;
    --vellum-shadow: 0 4px 20px rgba(0, 0, 0, 0.45);
  }

  .toolbar {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    height: 46px; padding: 0 8px; background: var(--vellum-surface);
    border-bottom: 1px solid var(--vellum-border); flex-shrink: 0;
    user-select: none; overflow-x: auto; scrollbar-width: thin;
  }
  .toolbar-group { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .toolbar span { white-space: nowrap; flex-shrink: 0; }
  button {
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    height: 28px; padding: 0 7px; border-radius: 6px;
    border: 1px solid var(--vellum-border); background: var(--vellum-surface);
    color: var(--vellum-text); font-size: 11.5px; cursor: pointer;
    white-space: nowrap; flex-shrink: 0;
  }

  button:hover:not(:disabled) {
    border-color: var(--vellum-accent);
    color: var(--vellum-accent);
  }

  button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .page-input {
    width: 48px;
    height: 28px;
    text-align: center;
    border-radius: 6px;
    border: 1px solid var(--vellum-border);
    background: var(--vellum-surface-alt);
    color: var(--vellum-text);
    font-size: 12px;
  }

  .badge {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    background: var(--vellum-surface-alt);
    border: 1px solid var(--vellum-border);
    color: var(--vellum-text-muted);
  }

  .badge.ok {
    color: #16a34a;
    border-color: rgba(22, 163, 74, 0.35);
  }

  .body {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    position: relative;
  }

  .sidebar {
    width: 240px;
    flex-shrink: 0;
    min-height: 0;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    background: var(--vellum-surface);
    border-right: 1px solid var(--vellum-border);
  }

  .sidebar-tabs {
    display: flex;
    border-bottom: 1px solid var(--vellum-border);
  }

  .sidebar-tab {
    flex: 1;
    border: none;
    border-radius: 0;
    height: 36px;
    background: transparent;
    color: var(--vellum-text-muted);
    font-weight: 500;
  }

  .sidebar-tab.active {
    color: var(--vellum-accent);
    border-bottom: 2px solid var(--vellum-accent);
  }

  .sidebar-content {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .thumb-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: 8px;
    border-radius: 8px;
    border: 2px solid transparent;
    background: var(--vellum-surface-alt);
  }

  .thumb-item.active {
    border-color: var(--vellum-accent);
  }

  .thumb-select {
    flex-direction: column; width: 100%; height: auto; padding: 0;
    background: transparent; border: none; font: inherit;
  }
  .thumb-select:focus-visible { outline: 2px solid var(--vellum-accent); outline-offset: 3px; }

  .thumb-canvas {
    max-width: 160px;
    background: #ffffff;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
  }

  .thumb-actions {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-top: 2px;
  }

  .thumb-action-btn {
    min-width: 24px;
    height: 22px;
    padding: 0 5px;
    font-size: 11px;
    border-radius: 4px;
  }

  .thumb-action-btn.danger:hover:not(:disabled) {
    border-color: #ef4444;
    color: #ef4444;
  }

  .outline-list { list-style: none; margin: 0; padding-left: 12px; }
  .outline-empty { color: var(--vellum-text-muted); margin: 8px; }

  .outline-btn {
    width: 100%;
    justify-content: flex-start;
    border: none;
    background: transparent;
    text-align: left;
    height: auto;
    padding: 6px 8px;
  }

  .viewport {
    flex: 1;
    overflow: auto;
    overflow-anchor: none;
    padding: 24px;
    display: flex;
    flex-direction: column;
    /* Oversized pages must start at the scroll origin, including a facing spread. */
    align-items: safe center;
    gap: 20px;
  }

  .page-slot {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #ffffff;
    box-shadow: var(--vellum-shadow);
    flex-shrink: 0;
  }

  .text-layer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    font: 1em/1 system-ui, sans-serif; /* Match the canvas font in measureTextWidthPx. */
    user-select: var(--vellum-text-select, text);
    -webkit-user-select: var(--vellum-text-select, text);
    pointer-events: auto;
  }

  .text-layer span {
    position: absolute;
    white-space: pre;
    color: transparent;
    cursor: var(--vellum-text-cursor, text);
    transform-origin: 0 0;
  }

  .text-layer ::selection {
    background: rgba(37, 99, 235, 0.28);
  }

  .search-bar {
    container: search / inline-size;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    background: var(--vellum-surface-alt);
    border-bottom: 1px solid var(--vellum-border);
    flex-shrink: 0;
  }

  .search-query, .search-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: inherit;
    min-width: 0;
  }

  .search-input {
    width: 220px;
    min-width: 0;
    height: 28px;
    padding: 0 8px;
    border-radius: 6px;
    border: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font-size: 12px;
  }

  .search-count {
    min-width: 56px;
    overflow-wrap: anywhere;
    font-size: 12px;
    color: var(--vellum-text-muted);
    text-align: center;
  }

  .search-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }

  .search-hit {
    position: absolute;
    background: rgba(250, 204, 21, 0.45);
    border-radius: 2px;
  }

  .search-hit.active {
    background: rgba(249, 115, 22, 0.55);
    outline: 1px solid rgba(234, 88, 12, 0.9);
  }

  .empty-state,
  .error-banner {
    margin: auto;
    max-width: 460px;
    padding: 28px;
    border-radius: 12px;
    background: var(--vellum-surface);
    border: 1px dashed var(--vellum-border);
    text-align: center;
    line-height: 1.5;
  }

  .error-banner {
    overflow-wrap: anywhere;
    border-style: solid;
    border-color: #ef4444;
    color: #ef4444;
  }

  .load-progress {
    height: 3px;
    width: 100%;
    background: var(--vellum-surface-alt);
    overflow: hidden;
    flex-shrink: 0;
  }

  .load-progress-bar {
    height: 100%;
    background: var(--vellum-accent);
    transition: width 120ms linear;
  }

  .viewport.view-facing {
    display: grid;
    grid-template-columns: repeat(2, auto);
    justify-content: safe center;
    align-content: start;
    gap: 20px;
  }
  .viewport.view-facing > :nth-child(odd of .page-slot) { justify-self: end; } /* Meet at the gutter. */

  .view-mode-select {
    height: 30px;
    padding: 0 6px;
    border-radius: 6px;
    border: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font-size: 12px;
  }

  .link-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 3;
  }

  .pdf-link {
    position: absolute;
    pointer-events: auto;
    display: block;
    background: transparent;
    border: 1px solid transparent;
    padding: 0;
    margin: 0;
    cursor: pointer;
    border-radius: 2px;
  }

  .pdf-link:hover {
    background: rgba(37, 99, 235, 0.12);
    border-color: rgba(37, 99, 235, 0.45);
  }

  input[type="file"] {
    display: none;
  }
  .sig-badge.neutral {
    color: #334155;
    border-color: rgba(100, 116, 139, 0.5);
    background: rgba(241, 245, 249, 0.9);
  }

  .page-spacer, .thumb-spacer { width: 1px; flex-shrink: 0; pointer-events: none; }
  .page-spacer { grid-column: 1 / -1; }
  textarea.form-field-input { resize: none; white-space: pre-wrap; }

  .load-error-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 8px 14px; background: #fef2f2; color: #991b1b; border-bottom: 1px solid #fecaca; font-size: 13px;
  }
  .load-error-banner span { overflow-wrap: anywhere; }

  .custom-panel {
    width: 260px; flex-shrink: 0; border-left: 1px solid var(--vellum-border);
    background: var(--vellum-surface); padding: 12px; overflow: auto;
  }
  .custom-panel-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
`;
