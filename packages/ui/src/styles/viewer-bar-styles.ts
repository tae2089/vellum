import { css } from "lit";

/** The top bar, its More menu and the page bar. Sizes come from viewerSizeStyles. */
export const viewerBarStyles = css`
  :host {
    /* One row of the page bar with its border, and the same gap above and below it. */
    --vellum-page-bar-space: calc(
      var(--vellum-control-md) + var(--vellum-space-2) + 2 * var(--vellum-space-4) + 2px
    );
    --vellum-page-bar-space-2: calc(
      var(--vellum-page-bar-space) + var(--vellum-control-md) + var(--vellum-space-half)
    );
  }

  .toolbar {
    container: bar / inline-size;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--vellum-space-3);
    box-sizing: border-box;
    min-height: var(--vellum-bar-height);
    padding: 0 var(--vellum-space-3);
    background: var(--vellum-surface);
    border-bottom: 1px solid var(--vellum-border);
    flex-shrink: 0;
    user-select: none;
    overflow-x: auto;
    scrollbar-width: thin;
  }
  .toolbar-group { display: flex; align-items: center; gap: var(--vellum-space-1); flex-shrink: 0; }
  .toolbar span { white-space: nowrap; flex-shrink: 0; }
  /* A long name gives way first, so the buttons stay on one line. */
  .toolbar > .toolbar-lead { flex: 1 1 0; min-width: 0; }
  /* As wide as the lead when there is room, which centres the mode switch between them. */
  .toolbar > .toolbar-end { flex: 1 1 0; min-width: max-content; justify-content: flex-end; }
  .toolbar .doc-title {
    flex: 0 1 auto;
    min-width: 0;
    margin-inline: var(--vellum-space-2);
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: var(--vellum-text-lg);
    font-weight: 600;
  }

  .icon {
    display: block;
    flex-shrink: 0;
    width: var(--vellum-icon-size);
    height: var(--vellum-icon-size);
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .icon-btn {
    width: var(--vellum-control-md);
    height: var(--vellum-control-md);
    padding: 0;
    border-color: transparent;
    border-radius: var(--vellum-radius-md);
    background: transparent;
  }
  .icon-btn:hover:not(:disabled) { border-color: transparent; background: var(--vellum-surface-alt); }
  .icon-btn[aria-pressed="true"],
  .more-menu:has(.menu-panel:popover-open) > .icon-btn {
    background: var(--vellum-accent-soft);
    color: var(--vellum-accent);
  }

  .text-btn, .custom-header-btn {
    height: var(--vellum-control-md);
    padding: 0 var(--vellum-space-3);
    border-radius: var(--vellum-radius-md);
    font-size: var(--vellum-text-md);
    font-weight: 600;
  }
  .primary-btn, .primary-btn:hover:not(:disabled) {
    border-color: var(--vellum-accent);
    background: var(--vellum-accent);
    color: var(--vellum-on-accent);
  }
  .primary-btn:hover:not(:disabled) { filter: brightness(1.1); }
  :is(.icon-btn, .text-btn, .custom-header-btn, .menu-item, .segmented button):focus-visible {
    outline: 2px solid var(--vellum-accent);
    outline-offset: 2px;
  }

  .menu-panel {
    position: fixed;
    inset: auto;
    box-sizing: border-box;
    width: var(--vellum-menu-width);
    max-width: calc(100vw - var(--vellum-space-3));
    margin: 0;
    padding: var(--vellum-space-1);
    overflow-y: auto;
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-lg);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    box-shadow: var(--vellum-shadow);
  }
  .menu-panel:focus { outline: none; }
  .menu-item {
    width: 100%;
    height: var(--vellum-control-md);
    justify-content: flex-start;
    gap: var(--vellum-space-3);
    padding: 0 var(--vellum-space-3);
    border-color: transparent;
    border-radius: var(--vellum-radius-sm);
    background: transparent;
    font-size: var(--vellum-text-md);
  }
  .menu-item:hover:not(:disabled) { border-color: transparent; background: var(--vellum-surface-alt); }
  .menu-label {
    padding: var(--vellum-space-2) var(--vellum-space-3) var(--vellum-space-1);
    color: var(--vellum-text-muted);
    font-size: var(--vellum-text-sm);
    font-weight: 600;
  }
  .segmented {
    display: flex;
    margin: var(--vellum-space-half) var(--vellum-space-1) var(--vellum-space-2);
    padding: var(--vellum-space-half);
    border-radius: var(--vellum-radius-md);
    background: var(--vellum-surface-alt);
  }
  .segmented button {
    flex: 1;
    height: var(--vellum-control-sm);
    border-color: transparent;
    border-radius: var(--vellum-radius-sm);
    background: transparent;
    color: var(--vellum-text-muted);
    font-size: var(--vellum-text-md);
    font-weight: 500;
  }
  .segmented button[aria-pressed="true"] {
    border-color: var(--vellum-border);
    background: var(--vellum-surface);
    color: var(--vellum-text);
    font-weight: 600;
  }
  .menu-panel .badge { display: inline-block; font-size: var(--vellum-text-sm); margin: var(--vellum-space-half) var(--vellum-space-1) var(--vellum-space-1); }

  .viewer-dock {
    position: absolute;
    inset: auto var(--vellum-space-2) var(--vellum-space-4);
    z-index: 10;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--vellum-space-half);
    box-sizing: border-box;
    width: fit-content;
    max-width: calc(100% - var(--vellum-space-4));
    margin-inline: auto;
    padding: var(--vellum-space-1);
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-lg);
    background: var(--vellum-surface);
    box-shadow: var(--vellum-shadow);
    font-size: var(--vellum-text-md);
    font-variant-numeric: tabular-nums;
    font-weight: 500;
    user-select: none;
  }
  .viewer-dock > * { flex-shrink: 0; }
  .dock-group { display: flex; gap: var(--vellum-space-half); }
  .dock-divider { width: 1px; height: var(--vellum-icon-size); margin: 0 var(--vellum-space-1); background: var(--vellum-border); }
  .dock-divider:last-child { display: none; }
  .dock-zoom { min-width: calc(var(--vellum-control-md) + var(--vellum-space-2)); text-align: center; }
  .dock-total { margin-inline: var(--vellum-space-1); color: var(--vellum-text-muted); white-space: nowrap; }
  .page-input {
    width: calc(var(--vellum-control-md) + var(--vellum-space-2));
    height: var(--vellum-control-sm);
    box-sizing: border-box;
    text-align: center;
    border-radius: var(--vellum-radius-sm);
    border: 1px solid var(--vellum-border);
    background: var(--vellum-surface-alt);
    color: var(--vellum-text);
    font: inherit;
    font-weight: 600;
    appearance: textfield;
  }
  .page-input::-webkit-inner-spin-button { display: none; }

  @container viewer (max-width: 768px) {
    .toolbar { padding: var(--vellum-space-1) var(--vellum-space-2); min-height: calc(var(--vellum-control-md) + var(--vellum-space-3)); }
    /* The name takes only what the buttons leave, and none of it on a phone. */
    .toolbar > .toolbar-lead { flex: 1 0 auto; }
    .toolbar .doc-title { flex: 1 1 0; contain: inline-size; }
  }
  /* What gives way first in a narrow window or a split pane is still in the More menu. */
  .menu-item[aria-pressed="true"] { background: var(--vellum-accent-soft); color: var(--vellum-accent); }
  .menu-overflow { display: none; }
  @container bar (max-width: 720px) {
    .toolbar-end > :is([data-action="print"], [data-action="merge-pdf"]) { display: none; }
    .menu-overflow { display: contents; }
  }
  /* The page bar takes two rows in a narrow window or a split pane. */
  @container stage (max-width: 570px) {
    .viewport { padding-bottom: var(--vellum-page-bar-space-2); }
  }
`;
