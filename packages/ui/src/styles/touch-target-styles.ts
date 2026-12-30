import { css } from "lit";

/** Shared by the viewer and by every panel and dialog that has a shadow root of its own. */
export const touchTargetStyles = css`
  /* Fingers need larger targets than a mouse pointer. */
  @media (pointer: coarse) {
    :is(button, select, summary, label:has(> input),
      input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"])
    ):not(.sr-only, .page-slot *) {
      box-sizing: border-box;
      min-width: 44px;
      min-height: 44px;
    }
    /* iOS zooms the page when a field with smaller text gets the focus, so no style may go below. */
    :is(input, select, textarea):not(.sr-only, .page-slot *) { font-size: 16px !important; }
  }
`;
