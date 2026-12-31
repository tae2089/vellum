import { css } from "lit";

/** Styles for direct in-place paragraph editing over HWP pages and the merged Text sync status pill. */
export const hwpInplaceStyles = css`
  .hwp-sync-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--vellum-space-1);
    height: var(--vellum-control-sm);
    padding: 0 var(--vellum-space-2);
    margin-inline-start: auto;
    border-radius: 999px;
    background: var(--vellum-accent-soft);
    color: var(--vellum-accent);
    font-size: var(--vellum-text-xs);
    font-weight: 600;
    white-space: nowrap;
  }
  .hwp-sync-pill[data-status="typing"],
  .hwp-sync-pill[data-status="saving"] {
    background: var(--vellum-warn-soft);
    color: var(--vellum-warn-text);
  }
  .hwp-inplace-layer {
    position: absolute;
    inset: 0;
    pointer-events: none;
    z-index: 6;
  }
  .hwp-inplace-layer[data-drag-active] {
    pointer-events: auto;
  }
  .hwp-para-hit {
    position: absolute;
    box-sizing: border-box;
    padding: 0;
    border: 1px dashed transparent;
    border-radius: 3px;
    background: transparent;
    cursor: text;
    pointer-events: auto;
    z-index: 1;
    transition: border-color 120ms ease, background-color 120ms ease;
  }
  .hwp-para-hit:hover {
    border-color: color-mix(in srgb, var(--vellum-accent) 55%, transparent);
    background: color-mix(in srgb, var(--vellum-accent) 6%, transparent);
  }
  .hwp-inplace-editor {
    position: absolute;
    box-sizing: border-box;
    pointer-events: auto;
    z-index: 4;
    border: 0;
    outline: 2px solid var(--vellum-accent);
    outline-offset: 1px;
    border-radius: 4px;
    background: #ffffff;
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--vellum-accent) 18%, transparent);
  }
  .hwp-inplace-editor:not([data-focused]) {
    border: 0;
    outline: 1px dashed color-mix(in srgb, var(--vellum-accent) 70%, transparent);
    outline-offset: 1px;
    background: transparent;
    box-shadow: none;
  }
  .hwp-inplace-editor:not([data-focused]) .hwp-inplace-textarea {
    background: transparent;
    color: transparent;
    caret-color: transparent;
  }
  .hwp-direct-tag {
    position: absolute;
    right: -2px;
    bottom: calc(100% + 5px);
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 7px;
    border-radius: 4px;
    background: var(--vellum-accent);
    color: var(--vellum-on-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
    pointer-events: none;
  }
  .hwp-inplace-textarea {
    box-sizing: border-box;
    display: block;
    width: 100%;
    height: auto;
    min-height: 1.4em;
    margin: 0;
    padding: 0;
    border: 0;
    outline: 0;
    resize: none;
    overflow: hidden;
    background: #ffffff;
    color: #16211d;
    font-family: "Noto Serif KR", "Batang", "Malgun Gothic", system-ui, serif;
    line-height: 1.6;
  }
  .hwp-insert-zone {
    position: absolute;
    height: 12px;
    transform: translateY(-50%);
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    pointer-events: auto;
    z-index: 2;
  }
  .hwp-insert-line {
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: 1px;
    background: color-mix(in srgb, var(--vellum-accent) 65%, transparent);
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease;
  }
  .hwp-insert-btn,
  .hwp-gap-handle {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 18px;
    padding: 0 6px;
    border: 1px solid var(--vellum-accent);
    border-radius: 999px;
    background: #ffffff;
    color: var(--vellum-accent);
    font-size: 11px;
    font-weight: 700;
    line-height: 1;
    white-space: nowrap;
    opacity: 0;
    cursor: pointer;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
    transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
  }
  .hwp-insert-btn {
    width: 18px;
    padding: 0;
  }
  .hwp-gap-handle {
    cursor: ns-resize;
    touch-action: none;
  }
  .hwp-insert-zone:hover .hwp-insert-line,
  .hwp-insert-zone:focus-within .hwp-insert-line,
  .hwp-insert-zone[data-adjusting] .hwp-insert-line,
  .hwp-insert-zone:hover .hwp-insert-btn,
  .hwp-insert-zone:focus-within .hwp-insert-btn,
  .hwp-insert-zone:hover .hwp-gap-handle,
  .hwp-insert-zone:focus-within .hwp-gap-handle,
  .hwp-insert-zone[data-adjusting] .hwp-gap-handle {
    opacity: 1;
  }
  .hwp-insert-btn:hover,
  .hwp-gap-handle:hover,
  .hwp-insert-zone[data-adjusting] .hwp-gap-handle {
    background: var(--vellum-accent);
    color: var(--vellum-on-accent);
  }
  .hwp-drop-guide {
    position: absolute;
    height: 2px;
    transform: translateY(-50%);
    background: var(--vellum-accent);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--vellum-accent) 22%, transparent);
    pointer-events: none;
    z-index: 5;
  }
  .hwp-drop-badge {
    position: absolute;
    right: 0;
    bottom: calc(100% + 4px);
    display: inline-flex;
    align-items: center;
    height: 18px;
    padding: 0 7px;
    border-radius: 4px;
    background: var(--vellum-accent);
    color: var(--vellum-on-accent);
    font-size: 11px;
    font-weight: 600;
    line-height: 1;
    white-space: nowrap;
  }
  .hwp-drag-para-btn[draggable="true"] {
    cursor: grab;
  }
  .hwp-drag-para-btn[draggable="true"]:active {
    cursor: grabbing;
  }
  .hwp-spacing-field {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--vellum-text-xs);
    color: var(--vellum-text-muted);
    white-space: nowrap;
  }
  .hwp-spacing-input {
    width: 48px;
    height: var(--vellum-control-sm);
    padding: 0 4px;
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-sm, 4px);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font-size: var(--vellum-text-xs);
    text-align: right;
  }
  .hwp-spacing-unit {
    font-size: 11px;
    color: var(--vellum-text-muted);
  }
  .hwp-align-btn {
    width: 30px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .hwp-align-btn svg {
    width: 15px;
    height: 15px;
  }
`;
