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
  select: svg`<path d="m6 4 12 8.2-5.4 1.2L9.8 19z" />`,
  highlight: svg`<path d="M8.5 13.5 16 5l3.5 3.2-7.7 8.3-4 .7zM5 20.5h14" />`,
  underline: svg`<path d="M7.5 4.5v6.3a4.5 4.5 0 0 0 9 0V4.5M6 20h12" />`,
  strikeOut: svg`<path d="M4.5 12h15M16 7.3C15.4 5.7 14 5 12 5 9.6 5 8 6.2 8 8c0 1 .5 1.8 1.3 2.400M8 16.500c.6 1.7 2 2.5 4 2.5 2.5 0 4.2-1.2 4.2-3.2 0-.6-.1-1-.4-1.5" />`,
  rectangle: svg`<rect x="4" y="6" width="16" height="12" rx="1" />`,
  ink: svg`<path d="M4 17c3-9 6-11 7-9s-4 8-1.5 8.500S15 11 16.5 11.5 15.5 16 20 15.5" />`,
  freeText: svg`<path d="M5.5 7V5h13v2M12 5v14M9.5 19h5" />`,
  note: svg`<path d="M4.5 5h15v11h-8l-4 3.500V16h-3z" />`,
  stamp: svg`<path d="M9.5 13c.7-2-1-3.5-1-5.500a3.5 3.5 0 0 1 7 0c0 2-1.7 3.5-1 5.500M5 13h14v4H5zM6 20.500h12" />`,
  signature: svg`<path d="M4 15c4-1 7-6 6-9-1.3-2.5-4 3-2.5 7s4-1 5-1 0 3 1.5 3 2-1.5 4-1.500M4 20h16" />`,
  redact: svg`<rect x="3.5" y="8.5" width="17" height="7" rx="1" fill="currentColor" /><path d="M5 5h9M5 19h12" />`,
  undo: svg`<path d="M8 5 4.5 8.5 8 12M5 8.500h9a5 5 0 0 1 0 10H9" />`,
  redo: svg`<path d="m16 5 3.5 3.500L16 12M19 8.500h-9a5 5 0 0 0 0 10h5" />`,
  edit: svg`<path d="m5 19 .8-3.800L16 5l3 3L8.8 18.200z" />`,
  reply: svg`<path d="M9.5 6 5 10.5 9.5 15M5.5 10.500H14c3.5 0 5 2 5 6.5" />`,
  trash: svg`<path d="M5 7h14M9.5 7V4.500h5V7M7 7l.8 12.500h8.400L17 7" />`,
  close: svg`<path d="m6.5 6.5 11 11M17.5 6.500l-11 11" />`,
  comments: svg`<path d="M4 5h16v11h-8l-4 3.500V16H4zM8 9h8M8 12h5" />`,
  drop: svg`<path d="M12 3.500c3 4 5.5 6.7 5.5 10a5.5 5.5 0 0 1-11 0c0-3.3 2.5-6 5.5-10z" />`,
  importFile: svg`<path d="M12 4v10M8.5 10.5 12 14l3.5-3.500M5 19.500h14" />`,
  exportFile: svg`<path d="M12 14V4M8.5 7.5 12 4l3.5 3.500M5 19.500h14" />`,
  merge: svg`<path d="M7 4v4c0 4 5 3 5 8v4M17 4v4c0 4-5 3-5 8M9.5 17.5 12 20l2.5-2.5" />`,
  layers: svg`<path d="m4 14 8 4 8-4M4 10l8 4 8-4-8-4z" />`,
  attachment: svg`<path d="m18.5 11.5-6.5 6.5a4 4 0 0 1-5.7-5.7l7-7a2.7 2.7 0 0 1 3.8 3.8l-7 7a1.3 1.3 0 0 1-1.9-1.9l6-6" />`,
  measure: svg`<path d="m3.5 15.5 12-12 5 5-12 12zM7 12l2 2M10 9l2.5 2.5M13 6l2 2" />`,
  alignLeft: svg`<path d="M4 6h16M4 10h11M4 14h16M4 18h11" />`,
  alignCenter: svg`<path d="M4 6h16M6.5 10h11M4 14h16M6.5 18h11" />`,
  alignRight: svg`<path d="M4 6h16M9 10h11M4 14h16M9 18h11" />`,
  alignJustify: svg`<path d="M4 6h16M4 10h16M4 14h16M4 18h16" />`,
  compare: svg`<path d="M4 5h7v14H4zM13 5h7v14h-7M6 9h3M15 9h3M15 12h3" />`,
  lock: svg`<rect x="5.5" y="10.5" width="13" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />`,
  shield: svg`<path d="m12 3 7.5 3v5.5c0 4.5-3 7.7-7.5 9.5-4.5-1.8-7.5-5-7.5-9.5V6z" />`,
  save: svg`<path d="M5 4.5h11l3.5 3.5v11.5h-14.5zM8.5 4.5v5h6v-5M8 19.5v-6h8v6" />`,
  warning: svg`<path d="M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4M12 17v.01" />`,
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
