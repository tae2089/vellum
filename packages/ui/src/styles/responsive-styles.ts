import { css } from "lit";

export const responsiveStyles = css`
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

    .annot-toolbar {
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
      flex-wrap: nowrap;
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

    .search-input {
      width: 140px;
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
`;
