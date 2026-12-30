import { css } from "lit";

/** WCAG AAA High-Contrast theme and RTL logical layout rules (#744). */
export const a11yThemeStyles = css`
  :host([theme="high-contrast"]) {
    color-scheme: dark;
    --vellum-bg: #000000;
    --vellum-surface: #000000;
    --vellum-surface-alt: #0a0a0a;
    --vellum-border: #ffffff;
    --vellum-text: #ffffff;
    --vellum-text-muted: #ffff00;
    --vellum-accent: #00ffff;
    --vellum-accent-soft: #003b3b;
    --vellum-on-accent: #000000;
    --vellum-danger: #ffffff;
    --vellum-danger-fill: #000000;
    --vellum-danger-soft: #000000;
    --vellum-danger-text: #ffffff;
    --vellum-warn-soft: #000000;
    --vellum-warn-text: #ffff00;
    --vellum-shadow: none;
    --vellum-tool-surface: #000000;
    --vellum-tool-raised: #000000;
    --vellum-tool-chip: #000000;
    --vellum-tool-border: #ffffff;
    --vellum-tool-divider: #ffffff;
    --vellum-tool-text: #ffffff;
    --vellum-tool-muted: #ffff00;
    --vellum-tool-accent: #00ffff;
    --vellum-tool-info-bg: #003b3b;
    --vellum-tool-ok-bg: #000000;
    --vellum-tool-ok-border: #00ffff;
    --vellum-tool-ok-text: #00ffff;
    --vellum-tool-warn-bg: #000000;
    --vellum-tool-warn-border: #ffff00;
    --vellum-tool-warn-text: #ffff00;
    --vellum-tool-err-bg: #000000;
    --vellum-tool-err-border: #ffffff;
    --vellum-tool-err-text: #ffffff;
  }

  :host([theme="high-contrast"]) :is(.icon-btn, .segmented button)[aria-pressed="true"] {
    border-color: var(--vellum-accent);
  }

  /* Fields without a colour of their own are light otherwise, with the white text on them. */
  :host([theme="high-contrast"]) vellum-tools-hub { color-scheme: dark; }

  :host([theme="high-contrast"]) button {
    border-width: 2px;
    font-weight: 700;
  }

  :host([theme="high-contrast"]) button:focus-visible,
  :host([theme="high-contrast"]) input:focus-visible,
  :host([theme="high-contrast"]) select:focus-visible {
    outline: 3px solid #ffff00;
    outline-offset: 2px;
  }

  :host([theme="high-contrast"]) .danger-btn:not(:disabled),
  :host([theme="high-contrast"]) .thumb-action-btn.danger:not(:disabled) {
    border-color: var(--vellum-text);
    color: var(--vellum-text);
  }

  :host([theme="high-contrast"]) .badge.ok {
    color: #00ff00;
    border-color: #00ff00;
  }

  :host([dir="rtl"]) {
    direction: rtl;
  }

  :host([dir="rtl"]) .toolbar,
  :host([dir="rtl"]) .toolbar-group {
    flex-direction: row-reverse;
  }

  /* A phone has the tools below the page instead, see small-view-styles. */
  @media not all and (max-width: 570px) {
    :host([dir="rtl"]) .body {
      flex-direction: row-reverse;
    }
  }

  :host([dir="rtl"]) .sidebar {
    border-right: none;
    border-left: 1px solid var(--vellum-border);
  }
`;
