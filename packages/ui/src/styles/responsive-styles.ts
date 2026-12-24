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
`;
