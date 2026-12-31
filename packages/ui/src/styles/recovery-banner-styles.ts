import { css } from "lit";

/** The buttons take their look from the viewer, so the prompt follows its themes and touch sizes. */
export const recoveryBannerStyles = css`
  .recovery-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 12px;
    padding: 8px 14px; border-bottom: 1px solid var(--vellum-accent);
    background: color-mix(in srgb, var(--vellum-accent) 10%, var(--vellum-surface));
    color: var(--vellum-text); font-size: 13px;
  }
  .recovery-banner-text { min-width: 0; overflow-wrap: anywhere; }
  .recovery-banner-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
  .recovery-banner button { height: 28px; padding: 0 12px; font-size: 12px; font-weight: 600; }
`;
