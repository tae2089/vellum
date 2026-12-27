import { css } from "lit";

export const responsiveStyles = css`
  /* The pages of a facing spread meet at the gutter. */
  .viewport.view-facing > :nth-child(odd of .page-slot) {
    justify-self: end;
  }
  /* Each split pane has its own available width. Let the groups move
     together first, then wrap their controls if a group alone is wider. */
  @media (min-width: 769px) {
    .toolbar {
      flex-wrap: wrap;
      height: auto;
      min-height: 46px;
      box-sizing: border-box;
      padding-block: 6px;
    }
    .toolbar > .toolbar-group,
    .annotation-toolbar > .toolbar-group {
      min-width: 0;
      max-width: 100%;
      flex-wrap: wrap;
    }
  }
  @media (max-width: 768px) {
    .toolbar {
      flex-wrap: nowrap;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      height: auto;
      min-height: 48px;
      padding: 6px 8px;
      gap: 6px;
    }

    .toolbar button {
      min-height: 36px;
      padding: 0 8px;
      white-space: nowrap;
    }

    .annotation-toolbar button {
      min-height: 36px;
    }

    .sidebar {
      position: absolute;
      inset: 0 auto 0 0;
      width: min(260px, 82vw);
      z-index: 20;
      box-shadow: 0 8px 28px rgba(15, 23, 42, 0.28);
    }

    .viewport {
      padding: 12px;
      touch-action: pan-x pan-y;
    }
  }

  /* A viewer in a split pane can be narrow even on a desktop. */
  @container search (max-width: 768px) {
    .search-query, .search-actions {
      flex-basis: 100%;
    }

    .search-bar button, .search-input {
      box-sizing: border-box;
      min-height: 40px;
      min-width: 44px;
    }

    .search-input {
      flex: 1 1 0;
    }

    .search-actions .danger-btn {
      margin-inline-start: auto;
    }
  }

  @container search (max-width: 340px) {
    .search-query, .search-actions {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    .search-input {
      grid-column: 1 / -1;
      width: 100%;
    }

    .search-actions .danger-btn {
      grid-column: span 2;
      margin-inline-start: 0;
    }

    .search-bar button, .search-count {
      white-space: normal;
      overflow-wrap: anywhere;
      min-width: 0;
      height: auto;
    }
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .doc-warnings-banner {
    background: #fef3c7;
    color: #92400e;
    border-bottom: 1px solid #f59e0b;
    padding: 6px 12px;
    font-size: 12px;
    flex-shrink: 0;
  }

  :host([theme="dark"]) .doc-warnings-banner {
    background: #451a03;
    color: #fde68a;
    border-bottom-color: #b45309;
  }

  .doc-warnings-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .doc-warnings-actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .doc-warnings-toggle,
  .doc-warnings-dismiss {
    height: 22px;
    padding: 0 6px;
    font-size: 11px;
    border-color: rgba(180, 83, 9, 0.4);
    background: transparent;
    color: inherit;
  }

  .doc-warnings-list {
    margin: 6px 0 2px;
    padding-left: 18px;
    max-height: 120px;
    overflow-y: auto;
    line-height: 1.4;
  }
  .doc-warnings-font {
    margin-top: 4px;
    line-height: 1.4;
  }
  .doc-warnings-font,
  .doc-warnings-list {
    overflow-wrap: anywhere;
  }
`;
