import { css } from "lit";

/**
 * Dark colours for the Tools Hub (#2617). The hub and its panels are separate shadow roots, so
 * they read inherited custom properties and fall back to their light colours when none are set.
 */
export const toolPanelTheme = css`
  :host([theme="dark"]) vellum-tools-hub {
    color-scheme: dark;
    --vellum-tool-surface: #19211e;
    --vellum-tool-raised: #222c28;
    --vellum-tool-chip: #2d3834;
    --vellum-tool-border: #46544e;
    --vellum-tool-divider: #2d3834;
    --vellum-tool-text: #f3f4f6;
    --vellum-tool-muted: #cbd5e1;
    --vellum-tool-accent: #62cda8;
    --vellum-tool-info-bg: #1f3a31;
    --vellum-tool-ok-bg: #052e16;
    --vellum-tool-ok-border: #166534;
    --vellum-tool-ok-text: #bbf7d0;
    --vellum-tool-warn-bg: #422006;
    --vellum-tool-warn-border: #854d0e;
    --vellum-tool-warn-text: #fde68a;
    --vellum-tool-err-bg: #450a0a;
    --vellum-tool-err-border: #991b1b;
    --vellum-tool-err-text: #fecaca;
  }
`;
