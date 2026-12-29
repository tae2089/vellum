import { svg } from "lit";

/** Line icons of the viewer's bars. Buttons that show only an icon need their own label. */
const paths = {
  panel: svg`<rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16" />`,
  search: svg`<circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" />`,
  print: svg`<path d="M7 9V4h10v5M7 17H4.5V9h15v8H17" /><rect x="7" y="14" width="10" height="6" />`,
  more: svg`<circle cx="5.5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="18.5" cy="12" r="1" />`,
  previous: svg`<path d="m14.5 6-6 6 6 6" />`,
  next: svg`<path d="m9.5 6 6 6-6 6" />`,
  minus: svg`<path d="M6 12h12" />`,
  plus: svg`<path d="M6 12h12M12 6v12" />`,
  fitWidth: svg`<path d="M4 5v14M20 5v14M7.5 12h9M10 9.5 7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5" />`,
  fitPage: svg`<rect x="5" y="3.5" width="14" height="17" rx="1.5" /><path d="M12 7.5v9M9.8 9.5 12 7.300l2.2 2.200M9.8 14.5l2.2 2.2 2.2-2.2" />`,
  continuous: svg`<path d="M7 3v5.5h10V3M7 21v-9h10v9" />`,
  single: svg`<rect x="6.5" y="4" width="11" height="16" rx="1.5" />`,
  facing: svg`<rect x="3.5" y="5" width="8" height="14" rx="1.2" /><rect x="12.5" y="5" width="8" height="14" rx="1.2" />`,
  rotate: svg`<path d="M19 12a7 7 0 1 1-2.3-5.200M19 4v4h-4" />`,
  file: svg`<path d="M6.5 3.5H14l4 4v13H6.5zM14 3.5v4h4" />`,
  flatten: svg`<path d="M6.5 3.5h11v11h-11zM4 18h16M4 21h16" />`,
};

export type IconName = keyof typeof paths;

export function icon(name: IconName) {
  return svg`<svg
    class="icon"
    viewBox="0 0 24 24"
    aria-hidden="true"
    focusable="false"
  >${paths[name]}</svg>`;
}
