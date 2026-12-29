import { css } from "lit";

/** Phones and portrait tablets, and a viewer that is just as narrow on a larger screen. */
export const smallViewStyles = css`
  /* Fingers need larger targets than a mouse pointer. */
  @media (pointer: coarse) {
    :host {
      --vellum-control-md: calc(44px * var(--vellum-scale, 1));
      --vellum-control-sm: calc(38px * var(--vellum-scale, 1));
    }
  }

  /* On an upright tablet the page keeps its width and a panel comes up from below. */
  @media (orientation: portrait) {
    @container body (max-width: 900px) {
      .side-panel {
        inset: auto 0 0 var(--vellum-rail-width);
        width: auto;
        max-width: none;
        height: 40%;
        border-width: 1px 0 0;
        border-radius: var(--vellum-radius-lg) var(--vellum-radius-lg) 0 0;
      }
    }
  }

  @container body (max-width: 570px) {
    .side-panel {
      inset: auto 0 0;
      width: auto;
      max-width: none;
      height: 62%;
      border-width: 1px 0 0;
      border-radius: var(--vellum-radius-lg) var(--vellum-radius-lg) 0 0;
    }
    .menu-tools { grid-template-columns: 1fr 1fr; }
  }

  /* The tools lie below the page in one row that scrolls sideways. */
  @media (max-width: 570px) {
    .body { flex-direction: column-reverse; }
    .body > .stage { width: 100%; }
    .annotation-toolbar {
      flex-direction: row;
      width: 100%;
      padding: var(--vellum-space-1);
      overflow: auto hidden;
      border: 0;
      border-top: 1px solid var(--vellum-border);
    }
    .tool-group { flex-direction: row; }
    .tool-group:not(:last-child)::after {
      width: 0;
      height: var(--vellum-icon-size);
      margin: 0 var(--vellum-space-1);
      border-top: 0;
      border-inline-start: 1px solid var(--vellum-border);
    }
    .tool-end { margin: 0; }
    .annotation-toolbar + .sidebar { inset-inline-start: 0; }

    .toolbar :is(.mode-switch, [data-action="save-pdf"]) { display: none; }
    .phone-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-shrink: 0;
      padding: var(--vellum-space-2) var(--vellum-space-3) max(var(--vellum-space-2), env(safe-area-inset-bottom));
      border-top: 1px solid var(--vellum-border);
      background: var(--vellum-surface);
    }
    .phone-bar .segmented { margin: 0; }
    .phone-bar .segmented button { padding: 0 var(--vellum-space-4); }
    .phone-bar .text-btn { margin-inline-start: auto; }

    /* One row over the page: the rest of the page bar is in the menu. */
    .viewer-dock :is(.dock-group, .dock-extra) { display: none; }
    :host { --vellum-page-bar-space-2: var(--vellum-page-bar-space); }
    .menu-view { display: grid; grid-template-columns: 1fr 1fr; }

    .menu-panel { width: calc(100vw - 12px); }
    .menu-tools { grid-template-columns: 1fr 1fr; }
    /* iOS zooms the page when a field with smaller text gets the focus. */
    .search-input, .reply-input, .note-input, .review-filter-input, .page-input { font-size: 16px; }
  }
`;
