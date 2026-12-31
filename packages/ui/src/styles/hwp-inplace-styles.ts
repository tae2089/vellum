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
  .hwp-para-hit {
    position: absolute;
    box-sizing: border-box;
    padding: 0;
    border: 1px dashed transparent;
    border-radius: 3px;
    background: transparent;
    cursor: text;
    pointer-events: auto;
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
`;
