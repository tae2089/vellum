import { css } from "lit";

/** Colours of the light and dark viewer. The high-contrast set is in a11y-theme-styles. */
export const viewerThemeStyles = css`
  :host {
    color-scheme: light;
    --vellum-bg: #e2e8e5;
    --vellum-surface: #ffffff;
    --vellum-surface-alt: #f0f4f2;
    --vellum-border: #d3dbd7;
    --vellum-text: #16211d;
    --vellum-text-muted: #586760;
    --vellum-accent: #0e6b52;
    --vellum-accent-soft: #dcefe7;
    --vellum-on-accent: #ffffff;
    --vellum-danger: #b3372f;
    --vellum-danger-fill: #b3372f;
    --vellum-danger-soft: #fdeeeb;
    --vellum-danger-text: #7d241d;
    --vellum-warn-soft: #fdf1d8;
    --vellum-warn-text: #6f4a06;
    --vellum-shadow: 0 1px 2px rgba(18, 38, 30, 0.1), 0 10px 28px rgba(18, 38, 30, 0.12);
  }

  :host([theme="dark"]) {
    color-scheme: dark;
    --vellum-bg: #0e1412;
    --vellum-surface: #19211e;
    --vellum-surface-alt: #222c28;
    --vellum-border: #2d3834;
    --vellum-text: #e7eeeb;
    --vellum-text-muted: #9baaa4;
    --vellum-accent: #62cda8;
    --vellum-accent-soft: #1f3a31;
    --vellum-on-accent: #08241b;
    --vellum-danger: #f09a90;
    --vellum-danger-fill: #b3372f;
    --vellum-danger-soft: #3a1f1c;
    --vellum-danger-text: #f6c3bb;
    --vellum-warn-soft: #3a2c10;
    --vellum-warn-text: #f3d08a;
    --vellum-shadow: 0 1px 2px rgba(0, 0, 0, 0.4), 0 12px 32px rgba(0, 0, 0, 0.45);
  }
`;

const scaled = (px: number) => css`calc(${px}px * var(--vellum-scale, 1))`;

/**
 * Size steps. A host page sets --vellum-scale on the viewer or on any parent to resize them all.
 * They do not follow the page's root font size as rem would. Hairlines, focus rings, shadows and
 * breakpoints stay in px.
 */
export const viewerSizeStyles = css`
  :host {
    --vellum-space-half: ${scaled(2)};
    --vellum-space-1: ${scaled(4)};
    --vellum-space-2: ${scaled(8)};
    --vellum-space-3: ${scaled(12)};
    --vellum-space-4: ${scaled(16)};
    --vellum-text-xs: ${scaled(11)};
    --vellum-text-sm: ${scaled(12)};
    --vellum-text-md: ${scaled(13)};
    --vellum-text-lg: ${scaled(14)};
    --vellum-control-sm: ${scaled(28)};
    --vellum-control-md: ${scaled(36)};
    --vellum-icon-size: ${scaled(20)};
    --vellum-radius-sm: ${scaled(6)};
    --vellum-radius-md: ${scaled(8)};
    --vellum-radius-lg: ${scaled(12)};
    --vellum-bar-height: ${scaled(56)};
    --vellum-menu-width: ${scaled(256)};
    --vellum-rail-width: ${scaled(76)};
    --vellum-tool-height: ${scaled(46)};
    --vellum-panel-width: ${scaled(320)};
  }
`;
