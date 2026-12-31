import { css } from "lit";
import { a11yThemeStyles } from "./a11y-theme-styles.js";
import { actionConfirmationStyles } from "./action-confirmation-styles.js";
import { annotationChromeStyles } from "./annotation-chrome-styles.js";
import { annotationStyles } from "./annotation-styles.js";
import { documentRulerStyles } from "./document-ruler-styles.js";
import { hwpInplaceStyles } from "./hwp-inplace-styles.js";
import { panelStyles } from "./panel-styles.js";
import { permissionStatusStyles } from "./permission-status-styles.js";
import { printBudgetStyles } from "./print-budget-styles.js";
import { responsiveStyles } from "./responsive-styles.js";
import { smallViewStyles } from "./small-view-styles.js";
import { toolPanelTheme } from "./tool-panel-theme.js";
import { touchTargetStyles } from "./touch-target-styles.js";
import { viewerBarStyles } from "./viewer-bar-styles.js";
import { viewerStyles } from "./viewer-styles.js";
import { viewerSizeStyles, viewerThemeStyles } from "./viewer-theme-styles.js";

export const vellumViewerStyles = [
  viewerThemeStyles,
  viewerSizeStyles,
  viewerStyles,
  viewerBarStyles,
  annotationStyles,
  annotationChromeStyles,
  hwpInplaceStyles,
  documentRulerStyles,
  responsiveStyles,
  actionConfirmationStyles,
  permissionStatusStyles,
  panelStyles,
  printBudgetStyles,
  touchTargetStyles,
  smallViewStyles,
  a11yThemeStyles,
  toolPanelTheme,
];

export const signatureStatusStyles = css`
  :host {
    display: block;
    font-family: system-ui, -apple-system, sans-serif;
    color: #18202c;
  }
  .badge {
    padding: 4px 10px;
    border-radius: 999px;
    border: 1px solid #cbd5e1;
    font-weight: 600;
    font-size: 12px;
    cursor: pointer;
  }
  .badge.ok {
    background: #dcfce7;
    border-color: #22c55e;
    color: #14532d;
  }
  .badge.warn {
    background: #fee2e2;
    border-color: #ef4444;
    color: #7f1d1d;
  }
  .badge.neutral {
    background: #f1f5f9;
    border-color: #94a3b8;
    color: #334155;
  }
  .sig-empty {
    font-size: 12px;
    color: #64748b;
    padding: 6px 10px;
    border: 1px dashed #cbd5e1;
    border-radius: 6px;
    display: inline-block;
  }
  .sig-panel {
    margin-top: 8px;
    border: 1px solid #cbd5e1;
    border-radius: 8px;
    background: #ffffff;
    padding: 10px 12px;
    font-size: 12px;
  }
  .sig-panel-failed {
    border-color: #dc2626;
    background: #fef2f2;
  }
  .sig-panel-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
    gap: 8px;
  }
  .sig-failure-banner {
    background: #fee2e2;
    border: 1px solid #fca5a5;
    color: #7f1d1d;
    border-radius: 6px;
    padding: 8px 10px;
    margin-bottom: 8px;
  }
  .sig-failure-banner p {
    margin: 4px 0 0;
  }
  .sig-failure-detail {
    display: block;
    margin-top: 4px;
    font-size: 11px;
    color: #991b1b;
  }
  .sig-policy-summary {
    font-size: 11px;
    color: #1e3a8a;
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    border-radius: 6px;
    padding: 4px 8px;
    margin-bottom: 8px;
  }
  .sig-item {
    border-top: 1px solid #e2e8f0;
    padding: 8px 0;
  }
  .sig-item:first-child {
    border-top: 0;
    padding-top: 0;
  }
  .sig-item-title {
    font-weight: 700;
    margin-bottom: 4px;
  }
  .sig-item-error {
    color: #b91c1c;
    background: #fef2f2;
    border-radius: 4px;
    padding: 4px 6px;
    margin-bottom: 4px;
  }
  .sig-item-indeterminate {
    color: #92400e;
    background: #fffbeb;
    border-radius: 4px;
    padding: 4px 6px;
    margin-bottom: 4px;
  }
  .sig-policy-violation {
    color: #9a3412;
    background: #fff7ed;
    border-radius: 4px;
    padding: 4px 6px;
    margin-bottom: 4px;
    font-weight: 600;
  }
  .sig-item-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    color: #475569;
  }
  .sig-weak-key {
    color: #b45309;
    font-weight: 600;
  }
  .sig-cert,
  .sig-digest {
    margin-top: 4px;
    color: #334155;
  }
  .sig-digest code {
    font-size: 11px;
    word-break: break-all;
  }
  .recovery-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--vellum-accent);
    background: color-mix(in srgb, var(--vellum-accent) 10%, var(--vellum-surface));
    color: var(--vellum-text);
    font-size: 13px;
  }
  .recovery-banner-actions {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .recovery-banner button {
    height: 28px;
    padding: 0 12px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .recovery-restore-btn {
    border: 1px solid var(--vellum-accent);
    background: var(--vellum-accent);
    color: var(--vellum-surface);
  }
  .recovery-discard-btn {
    border: 1px solid var(--vellum-border);
    background: var(--vellum-surface);
    color: var(--vellum-text);
  }
`;
