import { css } from "lit";

export const viewerStyles = css`
  :host {
    container: viewer / inline-size;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-height: 480px;
    background: var(--vellum-bg);
    color: var(--vellum-text);
    accent-color: var(--vellum-accent);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    box-sizing: border-box;
    overflow: hidden;
    overflow: clip;
  }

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

  .badge {
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    background: var(--vellum-surface-alt);
    border: 1px solid var(--vellum-border);
    color: var(--vellum-text-muted);
  }

  .badge.ok {
    color: var(--vellum-accent);
    border-color: var(--vellum-accent);
  }

  .body {
    container: body / inline-size;
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    position: relative;
  }

  .stage {
    container: stage / inline-size;
    flex: 1;
    min-width: 0;
    min-height: 0;
    position: relative;
    display: flex;
    flex-direction: column;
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
    border-bottom: 2px solid transparent;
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
    position: relative;
    flex: 1;
    min-width: 0;
    overflow: auto;
    overflow-anchor: none;
    /* The page bar floats here, so the end of the last page can scroll clear of it. */
    padding: 24px 24px var(--vellum-page-bar-space);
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

  .error-banner {
    max-width: 460px;
    padding: var(--vellum-space-3) var(--vellum-space-4);
    border: 1px solid;
    border-radius: var(--vellum-radius-lg);
    background: var(--vellum-surface);
    line-height: 1.5;
    text-align: center;
  }

  .error-banner {
    overflow-wrap: anywhere;
    border-color: var(--vellum-danger);
    color: var(--vellum-danger);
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

  .page-spacer, .thumb-spacer { width: 1px; flex-shrink: 0; pointer-events: none; }
  .page-spacer { grid-column: 1 / -1; }
  textarea.form-field-input { resize: none; white-space: pre-wrap; }

  .load-error-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: var(--vellum-space-2) var(--vellum-space-3); background: var(--vellum-danger-soft); color: var(--vellum-danger-text);
    border-bottom: 1px solid var(--vellum-border); font-size: var(--vellum-text-md);
  }
  .load-error-banner span { overflow-wrap: anywhere; }
  .save-failure-banner .save-again {
    height: auto; margin-left: auto; padding: 4px 10px;
    border-color: var(--vellum-danger-text); color: var(--vellum-danger-text);
  }
  .save-failure-banner [data-action="dismiss-save-failure"] {
    border-color: transparent; background: transparent; color: inherit;
  }

  .custom-panel {
    width: 260px; flex-shrink: 0; border-left: 1px solid var(--vellum-border);
    background: var(--vellum-surface); padding: 12px; overflow: auto;
  }
  .custom-panel-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
`;
