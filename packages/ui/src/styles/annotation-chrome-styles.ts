import { css } from "lit";

/** What surrounds the page in annotate mode. Sizes come from viewerSizeStyles. */
export const annotationChromeStyles = css`
  .mode-switch { flex-shrink: 0; margin: 0; }
  .mode-switch button { padding: 0 var(--vellum-space-4); }

  .annotation-toolbar {
    display: flex;
    flex-direction: column;
    align-items: center;
    flex-shrink: 0;
    box-sizing: border-box;
    width: var(--vellum-rail-width);
    padding: var(--vellum-space-2) 0;
    overflow: hidden auto;
    scrollbar-width: thin;
    border-inline-end: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
  }
  .tool-group { display: flex; flex-direction: column; align-items: center; flex-shrink: 0; gap: var(--vellum-space-half); }
  .tool-group:not(:last-child)::after {
    content: "";
    width: var(--vellum-control-md);
    margin: var(--vellum-space-1) 0;
    border-top: 1px solid var(--vellum-border);
  }
  .tool-end { margin-top: auto; }
  .tool-history { display: flex; }
  .annotation-toolbar .tool-btn {
    flex-direction: column;
    gap: var(--vellum-space-half);
    width: calc(var(--vellum-rail-width) - var(--vellum-space-3));
    height: auto;
    min-height: var(--vellum-tool-height);
    padding: var(--vellum-space-1) 0;
    border-color: transparent;
    border-radius: var(--vellum-radius-md);
    background: transparent;
    font-size: var(--vellum-text-xs);
    line-height: 1.2;
    white-space: normal;
  }
  .annotation-toolbar .tool-btn:hover:not(:disabled) { border-color: transparent; background: var(--vellum-surface-alt); }
  .annotation-toolbar .tool-btn.active { background: var(--vellum-accent-soft); color: var(--vellum-accent); font-weight: 700; }
  .tool-btn.danger:not(:disabled), .icon-btn.danger:not(:disabled) { color: var(--vellum-danger); }
  .annotation-toolbar .tool-btn.danger.active { background: var(--vellum-danger-soft); color: var(--vellum-danger); }
  .tool-btn:focus-visible, .stamp-option:focus-visible, .danger-fill:focus-visible {
    outline: 2px solid var(--vellum-accent);
    outline-offset: -2px;
  }

  /* A row above the page, so that it never covers a place where the tool is used. */
  .tool-options {
    display: flex;
    flex-wrap: wrap;
    flex-shrink: 0;
    gap: var(--vellum-space-1);
    padding: var(--vellum-space-2) var(--vellum-space-3);
    border-bottom: 1px solid var(--vellum-border);
    background: var(--vellum-surface-alt);
  }
  .stamp-option { height: var(--vellum-control-md); padding: 0 var(--vellum-space-2); font-size: var(--vellum-text-md); font-weight: 700; }
  .stamp-option[aria-pressed="true"] {
    border-color: var(--vellum-accent);
    background: var(--vellum-accent-soft);
    color: var(--vellum-accent);
  }
  .note-input {
    box-sizing: border-box;
    width: var(--vellum-menu-width);
    max-width: 100%;
    height: var(--vellum-control-md);
    padding: 0 var(--vellum-space-2);
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-sm);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font: inherit;
  }

  .redaction-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--vellum-space-1) var(--vellum-space-2);
    flex-shrink: 0;
    padding: var(--vellum-space-2) var(--vellum-space-3);
    border-bottom: 1px solid var(--vellum-border);
    background: var(--vellum-danger-soft);
    color: var(--vellum-danger-text);
    font-size: var(--vellum-text-md);
  }
  .danger-fill, .danger-fill:hover:not(:disabled) {
    height: var(--vellum-control-md);
    margin-inline-start: auto;
    padding: 0 var(--vellum-space-3);
    border-color: var(--vellum-danger-fill);
    border-radius: var(--vellum-radius-md);
    background: var(--vellum-danger-fill);
    color: #ffffff;
    font-size: var(--vellum-text-md);
    font-weight: 600;
  }

  .annot-actions {
    position: absolute;
    z-index: 7;
    display: flex;
    padding: var(--vellum-space-half);
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-md);
    background: var(--vellum-surface);
    box-shadow: var(--vellum-shadow);
    color: var(--vellum-text);
    font-size: var(--vellum-text-md);
    pointer-events: auto;
  }

  .side-panel {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    box-sizing: border-box;
    width: var(--vellum-panel-width);
    min-height: 0;
    border-inline-start: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
  }
  .side-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    padding: var(--vellum-space-2) var(--vellum-space-2) var(--vellum-space-2) var(--vellum-space-4);
    font-size: var(--vellum-text-lg);
  }
  .side-panel-content { flex: 1; min-height: 0; overflow-y: auto; }

  /* Where a panel would leave no room for the page, it lies over it, above the page bar. */
  @container body (max-width: 900px) {
    .side-panel {
      position: absolute;
      inset: var(--vellum-space-2) var(--vellum-space-2) var(--vellum-page-bar-space-2) auto;
      z-index: 15;
      max-width: calc(100% - var(--vellum-rail-width) - 2 * var(--vellum-space-2));
      border: 1px solid var(--vellum-border);
      border-radius: var(--vellum-radius-lg);
      box-shadow: var(--vellum-shadow);
      overflow: hidden;
    }
  }

  .review-panel { display: flex; flex-direction: column; font-size: var(--vellum-text-md); }
  .review-filters { display: grid; grid-template-columns: 1fr 1fr; gap: var(--vellum-space-2); padding: 0 0 var(--vellum-space-3); }
  .side-panel .review-filters { padding-inline: var(--vellum-space-4); border-bottom: 1px solid var(--vellum-border); }
  .review-filters > :is(.review-alias-toggle, .review-alias-hint, .review-filter-input) { grid-column: 1 / -1; }
  .review-filter-input, .reply-input {
    box-sizing: border-box;
    height: calc(var(--vellum-control-sm) + var(--vellum-space-half));
    min-width: 0;
    padding: 0 var(--vellum-space-2);
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-sm);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font-size: var(--vellum-text-sm);
  }
  .review-item {
    display: flex;
    flex-direction: column;
    gap: var(--vellum-space-2);
    padding: var(--vellum-space-3) 0;
    border-bottom: 1px solid var(--vellum-border);
  }
  .side-panel .review-item { padding-inline: var(--vellum-space-4); }
  .review-item.active { background: var(--vellum-accent-soft); }
  .review-item-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    height: auto;
    padding: 0;
    border: 0;
    background: transparent;
    font-size: var(--vellum-text-sm);
    font-weight: 600;
  }
  .review-type-badge { color: var(--vellum-accent); }
  .review-page-badge, .review-empty { color: var(--vellum-text-muted); font-size: var(--vellum-text-sm); }
  .review-empty { padding: var(--vellum-space-3) var(--vellum-space-4); }
  .review-author { font-weight: 600; }
  .review-preview, .review-reply-body { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
  .review-replies {
    display: flex;
    flex-direction: column;
    gap: var(--vellum-space-2);
    padding-inline-start: var(--vellum-space-3);
    border-inline-start: 2px solid var(--vellum-border);
  }
  .review-reply-form { display: flex; gap: var(--vellum-space-1); }
  .review-reply-form .reply-input { flex: 1; }
  .review-reply-form .tool-btn { height: calc(var(--vellum-control-sm) + var(--vellum-space-half)); font-size: var(--vellum-text-sm); }

  /* Option D HWP editing strip & inline paragraph bar — strictly reusing --vellum-* tokens. */
  .hwp-options { align-items: center; gap: var(--vellum-space-2); }
  .hwp-divider { width: 1px; height: var(--vellum-control-sm); background: var(--vellum-border); flex-shrink: 0; }
  .hwp-chip {
    display: inline-flex;
    align-items: center;
    height: var(--vellum-control-sm);
    padding: 0 var(--vellum-space-2);
    border-radius: var(--vellum-radius-sm);
    background: var(--vellum-surface);
    border: 1px solid var(--vellum-border);
    color: var(--vellum-text-muted);
    font-size: var(--vellum-text-sm);
    font-weight: 600;
    white-space: nowrap;
  }
  .hwp-badge-warn {
    display: inline-flex;
    align-items: center;
    height: var(--vellum-control-sm);
    padding: 0 var(--vellum-space-2);
    border-radius: 999px;
    background: var(--vellum-warn-soft);
    color: var(--vellum-warn-text);
    font-size: var(--vellum-text-xs);
    font-weight: 600;
  }
  .hwp-select-wrap {
    position: relative;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.375rem;
    height: var(--vellum-control-md);
    padding: 0 0.5rem 0 0.625rem;
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-sm);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font: inherit;
    font-size: var(--vellum-text-sm);
    font-weight: 600;
    cursor: pointer;
  }
  .hwp-select-wrap:hover:not([data-disabled]) { border-color: var(--vellum-accent); }
  .hwp-select-wrap[data-disabled] { opacity: 0.45; cursor: not-allowed; }
  .hwp-select-wrap:has(.hwp-select:focus-visible) {
    outline: 2px solid var(--vellum-accent);
    outline-offset: -2px;
  }
  .review-select-wrap {
    width: 100%;
    min-width: 0;
    height: calc(var(--vellum-control-sm) + var(--vellum-space-half));
    font-weight: 500;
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
    color: var(--vellum-text-muted);
  }
  .hwp-select {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    border: 0;
    opacity: 0;
    cursor: pointer;
    font: inherit;
  }
  .hwp-num-input {
    box-sizing: border-box;
    height: var(--vellum-control-md);
    width: 3.75rem;
    padding: 0 0.5rem;
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-sm);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font: inherit;
    font-size: var(--vellum-text-sm);
  }
  .hwp-field { display: inline-flex; align-items: center; gap: var(--vellum-space-1); font-size: var(--vellum-text-sm); color: var(--vellum-text-muted); }
  .hwp-input-sizer {
    display: inline-grid;
    align-items: center;
    max-width: 100%;
  }
  .hwp-input-sizer::after,
  .hwp-input-sizer > .hwp-short-input {
    grid-area: 1 / 1;
    box-sizing: border-box;
    font: inherit;
    padding: 0 var(--vellum-space-2);
    border: 1px solid transparent;
  }
  .hwp-input-sizer::after {
    content: attr(data-placeholder) " ";
    visibility: hidden;
    white-space: pre;
    pointer-events: none;
    height: 0;
    overflow: hidden;
  }
  .hwp-input-sizer > .hwp-short-input {
    width: 100%;
    min-width: 12ch;
    max-width: 100%;
    border-color: var(--vellum-border);
  }
  .hwp-opt-btn { font-size: var(--vellum-text-sm); font-weight: 600; }
  .hwp-color-wrap {
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: var(--vellum-space-1);
    height: var(--vellum-control-md);
    padding: 0 var(--vellum-space-2);
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-sm);
    background: var(--vellum-surface);
    font-size: var(--vellum-text-sm);
    font-weight: 700;
    cursor: pointer;
  }
  .hwp-color { width: 18px; height: 18px; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .hwp-inline-editor {
    display: flex;
    align-items: center;
    gap: var(--vellum-space-2);
    flex-shrink: 0;
    padding: var(--vellum-space-2) var(--vellum-space-3);
    border-bottom: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
  }
  .hwp-inline-input { flex: 1 1 auto; width: auto; min-width: 0; }
  .hwp-banners { display: flex; flex-direction: column; flex-shrink: 0; }
  .hwp-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--vellum-space-2);
    padding: var(--vellum-space-2) var(--vellum-space-3);
    border-bottom: 1px solid var(--vellum-border);
    font-size: var(--vellum-text-sm);
    line-height: 1.4;
  }
  .hwp-banner.success { background: var(--vellum-accent-soft); color: var(--vellum-accent); }
  .hwp-banner.warning { background: var(--vellum-warn-soft); color: var(--vellum-warn-text); }
  .hwp-banner.error { background: var(--vellum-danger-soft); color: var(--vellum-danger-text); }
`;
