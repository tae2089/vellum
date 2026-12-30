import { css } from "lit";

/** Panels beside the page, status badges, sheet tabs and the page before a document is open. */
export const panelStyles = css`
  /* One panel at a time: a signature report covers a tool, and a tool covers the comments. */
  vellum-tools-hub:not([open]),
  .body:has(vellum-tools-hub[open]) .comments-panel,
  .body:has(.sig-panel) :is(.comments-panel, vellum-tools-hub) { display: none; }
  /* Two documents side by side need the whole width. */
  .body > vellum-tools-hub.side-panel[activetab="diff"] {
    position: absolute;
    inset: 0;
    z-index: 16;
    width: auto;
    height: auto;
    max-width: none;
    border: 0;
    border-radius: 0;
  }

  .badge.sig-badge, .badge.permission-badge {
    display: inline-flex;
    align-items: center;
    height: var(--vellum-control-sm);
    padding: 0 var(--vellum-space-2);
    border-radius: var(--vellum-radius-sm);
    border-color: transparent;
    background: var(--vellum-surface-alt);
    color: var(--vellum-text);
    font-size: var(--vellum-text-sm);
    font-weight: 600;
  }
  .badge.sig-badge.ok, .badge.permission-badge.ok { background: var(--vellum-accent-soft); color: var(--vellum-accent); }
  .badge.sig-badge.warn { background: var(--vellum-danger-soft); color: var(--vellum-danger-text); }
  .badge.sig-badge.sig-failed, .badge.permission-badge.warn { background: var(--vellum-warn-soft); color: var(--vellum-warn-text); }
  .badge.permission-badge.neutral, .badge.sig-badge.neutral { border-color: var(--vellum-border); }

  .sig-panel-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    padding: var(--vellum-space-2) var(--vellum-space-2) var(--vellum-space-2) var(--vellum-space-4);
    font-size: var(--vellum-text-lg);
  }
  .sig-panel-header button { height: var(--vellum-control-md); border-color: transparent; background: transparent; font-size: var(--vellum-text-md); }
  .sig-panel-list { flex: 1; min-height: 0; overflow-y: auto; }
  .sig-panel > :is(.sig-policy-summary, .sig-failure-banner) { padding: var(--vellum-space-2) var(--vellum-space-4); }
  .sig-failure-banner { background: var(--vellum-warn-soft); color: var(--vellum-warn-text); }
  .sig-item {
    display: flex;
    flex-direction: column;
    gap: var(--vellum-space-2);
    padding: var(--vellum-space-3) var(--vellum-space-4);
    border-top: 1px solid var(--vellum-border);
    font-size: var(--vellum-text-md);
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .sig-item-title { font-size: var(--vellum-text-lg); font-weight: 700; }
  .sig-item-meta { display: grid; gap: var(--vellum-space-1); color: var(--vellum-text-muted); }
  .sig-digest { display: grid; gap: var(--vellum-space-1); color: var(--vellum-text-muted); font-size: var(--vellum-text-sm); word-break: break-all; }
  .sig-digest code { color: var(--vellum-text); }

  .sheet-tabs {
    display: flex;
    flex-shrink: 0;
    gap: var(--vellum-space-half);
    padding: 0 var(--vellum-space-3);
    overflow-x: auto;
    scrollbar-width: thin;
    border-top: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
  }
  .sheet-tab {
    height: calc(var(--vellum-control-md) + var(--vellum-space-1));
    padding: 0 var(--vellum-space-3);
    border: 0;
    border-top: 3px solid transparent;
    border-radius: 0;
    background: transparent;
    color: var(--vellum-text-muted);
    font-size: var(--vellum-text-md);
  }
  .sheet-tab[aria-current] { border-top-color: var(--vellum-accent); background: var(--vellum-accent-soft); color: var(--vellum-accent); font-weight: 700; }
  .sheet-tab:focus-visible { outline: 2px solid var(--vellum-accent); outline-offset: -2px; }
  /* The page bar floats above the tabs instead of over them. */
  .stage:has(.sheet-tabs) .viewer-dock { bottom: calc(var(--vellum-control-md) + var(--vellum-space-1) + var(--vellum-space-4) + 1px); }

  .menu-tools { display: grid; grid-template-columns: 1fr; }
  .menu-count { margin-inline-start: auto; color: var(--vellum-text-muted); font-size: var(--vellum-text-sm); }

  .start-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--vellum-space-3);
    max-width: 480px;
    margin: auto;
    padding: var(--vellum-space-4);
    line-height: 1.6;
    text-align: center;
    word-break: keep-all;
  }
  .start-state strong { font-size: calc(var(--vellum-text-lg) * 1.8); letter-spacing: -0.02em; line-height: 1.3; }
  .error-banner strong { font-size: inherit; }
  .start-state p { margin: 0; color: var(--vellum-text-muted); font-size: var(--vellum-text-lg); }
  .start-state .primary-btn { height: calc(var(--vellum-control-md) + var(--vellum-space-2)); padding: 0 var(--vellum-space-4); font-size: var(--vellum-text-lg); }
  .start-papers { position: relative; width: 220px; height: 170px; margin-bottom: var(--vellum-space-3); }
  .start-papers i, .start-paper {
    position: absolute;
    inset: 8px auto auto 56px;
    width: 108px;
    height: 142px;
    border-radius: 3px;
    background: color-mix(in srgb, var(--vellum-surface) 78%, transparent);
    box-shadow: 0 10px 24px rgba(18, 38, 30, 0.1);
  }
  .start-papers i:first-child { background: color-mix(in srgb, var(--vellum-accent) 32%, transparent); transform: translate(-32px, 8px) rotate(-13deg); }
  .start-papers i:nth-child(2) { background: rgba(255, 220, 100, 0.5); transform: translate(32px, 8px) rotate(11deg); }
  .start-paper.failed { position: static; display: grid; place-items: center; color: var(--vellum-danger); transform: rotate(-3deg); }
  .start-paper .icon { width: 42px; height: 42px; }

  .loading-page {
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex-shrink: 0;
    box-sizing: border-box;
    width: min(620px, 100%);
    height: 800px;
    padding: 64px;
    background: #ffffff;
    box-shadow: var(--vellum-shadow);
  }
  .loading-page i { height: 11px; border-radius: 3px; background: #e9eeeb; }
  .loading-page i:first-child { height: 22px; margin-bottom: 20px; }
  .loading-state {
    position: absolute;
    inset: auto 0 var(--vellum-space-4);
    box-sizing: border-box;
    width: var(--vellum-menu-width);
    margin-inline: auto;
    padding: var(--vellum-space-3) var(--vellum-space-4);
    border: 1px solid var(--vellum-border);
    border-radius: var(--vellum-radius-lg);
    background: var(--vellum-surface);
    box-shadow: var(--vellum-shadow);
    font-size: var(--vellum-text-md);
    font-weight: 600;
  }
  .loading-track { height: 5px; margin-top: var(--vellum-space-2); overflow: hidden; border-radius: 3px; background: var(--vellum-surface-alt); }
  .loading-track i { display: block; height: 100%; border-radius: 3px; background: var(--vellum-accent); }
  .loading-track.unknown i { animation: loading-slide 1.4s ease-in-out infinite; }
  @keyframes loading-slide { from { transform: translateX(-100%); } to { transform: translateX(300%); } }
  @media (prefers-reduced-motion: reduce) { .loading-track.unknown i { animation: none; } }

  .phone-bar, .menu-view { display: none; }
`;
