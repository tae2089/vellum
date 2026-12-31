import { css } from "lit";

/** Horizontal document ruler bar shown above DOCX and HWP/HWPX/HML page viewports. */
export const documentRulerStyles = css`
  .doc-ruler-bar {
    position: relative;
    flex-shrink: 0;
    height: 1.5rem;
    overflow: hidden;
    display: flex;
    justify-content: center;
    align-items: stretch;
    background: var(--vellum-surface);
    border-bottom: 1px solid var(--vellum-border);
    color: var(--vellum-text-muted);
    font-size: 0.625rem;
    line-height: 1;
    user-select: none;
  }
  .doc-ruler-track {
    position: relative;
    flex-shrink: 0;
    height: 100%;
    background: var(--vellum-surface);
    box-sizing: border-box;
    border-inline: 1px solid var(--vellum-border);
    will-change: transform;
  }
  .doc-ruler-margin {
    position: absolute;
    top: 0;
    bottom: 0;
    background: color-mix(in srgb, var(--vellum-bg) 78%, var(--vellum-border));
    pointer-events: none;
  }
  .doc-ruler-margin.left {
    left: 0;
    border-right: 1px solid var(--vellum-border);
  }
  .doc-ruler-margin.right {
    right: 0;
    border-left: 1px solid var(--vellum-border);
  }
  .doc-ruler-tick {
    position: absolute;
    bottom: 0;
    width: 1px;
    background: var(--vellum-text-muted);
    opacity: 0.55;
    pointer-events: none;
  }
  .doc-ruler-tick.major {
    height: 0.5625rem;
    opacity: 0.85;
  }
  .doc-ruler-tick.minor {
    height: 0.3125rem;
  }
  .doc-ruler-num {
    position: absolute;
    top: 0.1875rem;
    transform: translateX(-50%);
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: var(--vellum-text-muted);
    pointer-events: none;
  }
  .ruler-toggle-btn {
    height: var(--vellum-control-sm);
    padding: 0 var(--vellum-space-2);
    font-size: var(--vellum-text-sm);
    font-weight: 600;
    white-space: nowrap;
  }
  .ruler-toggle-btn[aria-pressed="true"] {
    background: var(--vellum-accent-soft);
    border-color: var(--vellum-accent);
    color: var(--vellum-accent);
  }
`;
