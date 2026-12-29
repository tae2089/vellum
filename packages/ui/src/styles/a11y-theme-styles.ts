import { css } from "lit";

/** WCAG AAA High-Contrast theme and RTL logical layout rules (#744). */
export const a11yThemeStyles = css`
  :host([theme="high-contrast"]) {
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
    --vellum-shadow: none;
  }

  :host([theme="high-contrast"]) :is(.icon-btn, .segmented button)[aria-pressed="true"] {
    border-color: var(--vellum-accent);
  }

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

  :host([dir="rtl"]) .body {
    flex-direction: row-reverse;
  }

  :host([dir="rtl"]) .sidebar {
    border-right: none;
    border-left: 1px solid var(--vellum-border);
  }
`;
