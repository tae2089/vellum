import type { PptxPatternFill } from "./pptx-types.js";

/** OOXML DrawingML `ST_PresetColorVal` mapping (lowercase keys) (#1668). */
const PRESET_COLOR_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["aliceblue", "#f0f8ff"],
  ["antiquewhite", "#faebd7"],
  ["aqua", "#00ffff"],
  ["aquamarine", "#7fffd4"],
  ["azure", "#f0ffff"],
  ["beige", "#f5f5dc"],
  ["bisque", "#ffe4c4"],
  ["black", "#000000"],
  ["blanchedalmond", "#ffebcd"],
  ["blue", "#0000ff"],
  ["blueviolet", "#8a2be2"],
  ["brown", "#a52a2a"],
  ["burlywood", "#deb887"],
  ["cadetblue", "#5f9ea0"],
  ["chartreuse", "#7fff00"],
  ["chocolate", "#d2691e"],
  ["coral", "#ff7f50"],
  ["cornflowerblue", "#6495ed"],
  ["cornsilk", "#fff8dc"],
  ["crimson", "#dc143c"],
  ["cyan", "#00ffff"],
  ["darkblue", "#00008b"],
  ["darkcyan", "#008b8b"],
  ["darkgoldenrod", "#b8860b"],
  ["darkgray", "#a9a9a9"],
  ["darkgreen", "#006400"],
  ["darkgrey", "#a9a9a9"],
  ["darkkhaki", "#bdb76b"],
  ["darkmagenta", "#8b008b"],
  ["darkolivegreen", "#556b2f"],
  ["darkorange", "#ff8c00"],
  ["darkorchid", "#9932cc"],
  ["darkred", "#8b0000"],
  ["darksalmon", "#e9967a"],
  ["darkseagreen", "#8fbc8f"],
  ["darkslateblue", "#483d8b"],
  ["darkslategray", "#2f4f4f"],
  ["darkslategrey", "#2f4f4f"],
  ["darkturquoise", "#00ced1"],
  ["darkviolet", "#9400d3"],
  ["deeppink", "#ff1493"],
  ["deepskyblue", "#00bfff"],
  ["dimgray", "#696969"],
  ["dimgrey", "#696969"],
  ["dkblue", "#00008b"],
  ["dkcyan", "#008b8b"],
  ["dkgoldenrod", "#b8860b"],
  ["dkgray", "#a9a9a9"],
  ["dkgreen", "#006400"],
  ["dkgrey", "#a9a9a9"],
  ["dkkhaki", "#bdb76b"],
  ["dkmagenta", "#8b008b"],
  ["dkolivegreen", "#556b2f"],
  ["dkorange", "#ff8c00"],
  ["dkorchid", "#9932cc"],
  ["dkred", "#8b0000"],
  ["dksalmon", "#e9967a"],
  ["dkseagreen", "#8fbc8f"],
  ["dkslateblue", "#483d8b"],
  ["dkslategray", "#2f4f4f"],
  ["dkslategrey", "#2f4f4f"],
  ["dkturquoise", "#00ced1"],
  ["dkviolet", "#9400d3"],
  ["dodgerblue", "#1e90ff"],
  ["firebrick", "#b22222"],
  ["floralwhite", "#fffaf0"],
  ["forestgreen", "#228b22"],
  ["fuchsia", "#ff00ff"],
  ["gainsboro", "#dcdcdc"],
  ["ghostwhite", "#f8f8ff"],
  ["gold", "#ffd700"],
  ["goldenrod", "#daa520"],
  ["gray", "#808080"],
  ["green", "#008000"],
  ["greenyellow", "#adff2f"],
  ["grey", "#808080"],
  ["honeydew", "#f0fff0"],
  ["hotpink", "#ff69b4"],
  ["indianred", "#cd5c5c"],
  ["indigo", "#4b0082"],
  ["ivory", "#fffff0"],
  ["khaki", "#f0e68c"],
  ["lavender", "#e6e6fa"],
  ["lavenderblush", "#fff0f5"],
  ["lawngreen", "#7cfc00"],
  ["lemonchiffon", "#fffacd"],
  ["lightblue", "#add8e6"],
  ["lightcoral", "#f08080"],
  ["lightcyan", "#e0ffff"],
  ["lightgoldenrodyellow", "#fafad2"],
  ["lightgray", "#d3d3d3"],
  ["lightgreen", "#90ee90"],
  ["lightgrey", "#d3d3d3"],
  ["lightpink", "#ffb6c1"],
  ["lightsalmon", "#ffa07a"],
  ["lightseagreen", "#20b2aa"],
  ["lightskyblue", "#87cefa"],
  ["lightslategray", "#778899"],
  ["lightslategrey", "#778899"],
  ["lightsteelblue", "#b0c4de"],
  ["lightyellow", "#ffffe0"],
  ["lime", "#00ff00"],
  ["limegreen", "#32cd32"],
  ["linen", "#faf0e6"],
  ["ltblue", "#add8e6"],
  ["ltcoral", "#f08080"],
  ["ltcyan", "#e0ffff"],
  ["ltgoldenrodyellow", "#fafad2"],
  ["ltgray", "#d3d3d3"],
  ["ltgreen", "#90ee90"],
  ["ltgrey", "#d3d3d3"],
  ["ltpink", "#ffb6c1"],
  ["ltsalmon", "#ffa07a"],
  ["ltseagreen", "#20b2aa"],
  ["ltskyblue", "#87cefa"],
  ["ltslategray", "#778899"],
  ["ltslategrey", "#778899"],
  ["ltsteelblue", "#b0c4de"],
  ["ltyellow", "#ffffe0"],
  ["magenta", "#ff00ff"],
  ["maroon", "#800000"],
  ["medaquamarine", "#66cdaa"],
  ["medblue", "#0000cd"],
  ["mediumaquamarine", "#66cdaa"],
  ["mediumblue", "#0000cd"],
  ["mediumorchid", "#ba55d3"],
  ["mediumpurple", "#9370db"],
  ["mediumseagreen", "#3cb371"],
  ["mediumslateblue", "#7b68ee"],
  ["mediumspringgreen", "#00fa9a"],
  ["mediumturquoise", "#48d1cc"],
  ["mediumvioletred", "#c71585"],
  ["medorchid", "#ba55d3"],
  ["medpurple", "#9370db"],
  ["medseagreen", "#3cb371"],
  ["medslateblue", "#7b68ee"],
  ["medspringgreen", "#00fa9a"],
  ["medturquoise", "#48d1cc"],
  ["medvioletred", "#c71585"],
  ["midnightblue", "#191970"],
  ["mintcream", "#f5fffa"],
  ["mistyrose", "#ffe4e1"],
  ["moccasin", "#ffe4b5"],
  ["navajowhite", "#ffdead"],
  ["navy", "#000080"],
  ["oldlace", "#fdf5e6"],
  ["olive", "#808000"],
  ["olivedrab", "#6b8e23"],
  ["orange", "#ffa500"],
  ["orangered", "#ff4500"],
  ["orchid", "#da70d6"],
  ["palegoldenrod", "#eee8aa"],
  ["palegreen", "#98fb98"],
  ["paleturquoise", "#afeeee"],
  ["palevioletred", "#db7093"],
  ["papayawhip", "#ffefd5"],
  ["peachpuff", "#ffdab9"],
  ["peru", "#cd853f"],
  ["pink", "#ffc0cb"],
  ["plum", "#dda0dd"],
  ["powderblue", "#b0e0e6"],
  ["purple", "#800080"],
  ["red", "#ff0000"],
  ["rosybrown", "#bc8f8f"],
  ["royalblue", "#4169e1"],
  ["saddlebrown", "#8b4513"],
  ["salmon", "#fa8072"],
  ["sandybrown", "#f4a460"],
  ["seagreen", "#2e8b57"],
  ["seashell", "#fff5ee"],
  ["sienna", "#a0522d"],
  ["silver", "#c0c0c0"],
  ["skyblue", "#87ceeb"],
  ["slateblue", "#6a5acd"],
  ["slategray", "#708090"],
  ["slategrey", "#708090"],
  ["snow", "#fffafa"],
  ["springgreen", "#00ff7f"],
  ["steelblue", "#4682b4"],
  ["tan", "#d2b48c"],
  ["teal", "#008080"],
  ["thistle", "#d8bfd8"],
  ["tomato", "#ff6347"],
  ["turquoise", "#40e0d0"],
  ["violet", "#ee82ee"],
  ["wheat", "#f5deb3"],
  ["white", "#ffffff"],
  ["whitesmoke", "#f5f5f5"],
  ["yellow", "#ffff00"],
  ["yellowgreen", "#9acd32"],
];

export const PRESET_COLORS: ReadonlyMap<string, string> = new Map(PRESET_COLOR_ENTRIES);

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function toHex(r: number, g: number, b: number): string {
  const byte = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

function hue2rgb(p: number, q: number, tRaw: number): number {
  let t = tRaw;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
}

/** Converts `<a:prstClr val="..."/>` to lowercase `#rrggbb` (#1668). */
export function resolvePresetColor(val: string | null): string | null {
  if (!val) return null;
  return PRESET_COLORS.get(val.trim().toLowerCase()) ?? null;
}

/** Converts OOXML `<a:hslClr hue="0..21600000" sat="0..100000" lum="0..100000"/>` to `#rrggbb` (#1668). */
export function resolveHslColor(
  hueRaw: string | null,
  satRaw: string | null,
  lumRaw: string | null,
): string | null {
  const hue = hueRaw !== null ? Number.parseFloat(hueRaw) : Number.NaN;
  const sat = satRaw !== null ? Number.parseFloat(satRaw) : Number.NaN;
  const lum = lumRaw !== null ? Number.parseFloat(lumRaw) : Number.NaN;
  if (!Number.isFinite(hue) || !Number.isFinite(sat) || !Number.isFinite(lum)) return null;
  const h = ((((hue / 60000) % 360) + 360) % 360) / 360;
  const [r, g, b] = hslToRgb(h, clamp01(sat / 100000), clamp01(lum / 100000));
  return toHex(r, g, b);
}

/** Converts OOXML `<a:scrgbClr r="..." g="..." b="..."/>` (1/1000% units) to `#rrggbb` (#1668). */
export function resolveScrgbColor(
  rRaw: string | null,
  gRaw: string | null,
  bRaw: string | null,
): string | null {
  const r = rRaw !== null ? Number.parseFloat(rRaw) : Number.NaN;
  const g = gRaw !== null ? Number.parseFloat(gRaw) : Number.NaN;
  const b = bRaw !== null ? Number.parseFloat(bRaw) : Number.NaN;
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  return toHex(clamp01(r / 100000), clamp01(g / 100000), clamp01(b / 100000));
}

function parseColorRgba(color: string): [number, number, number, number] {
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return [
      Number.parseInt(trimmed.slice(1, 3), 16),
      Number.parseInt(trimmed.slice(3, 5), 16),
      Number.parseInt(trimmed.slice(5, 7), 16),
      1,
    ];
  }
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(trimmed);
  if (rgba) {
    return [
      Number(rgba[1]),
      Number(rgba[2]),
      Number(rgba[3]),
      rgba[4] !== undefined ? clamp01(Number(rgba[4])) : 1,
    ];
  }
  return [128, 128, 128, 1];
}

/** Estimates foreground coverage ratio `[0..1]` for OOXML `ST_PresetPatternVal` (#1670). */
export function parsePatternFgRatio(preset: string | null): number {
  const p = (preset ?? "pct50").toLowerCase();
  const pct = /^pct(\d+)$/.exec(p);
  if (pct?.[1]) return clamp01(Number.parseInt(pct[1], 10) / 100);
  if (p.startsWith("dk")) return 0.55;
  if (p.startsWith("lt") || p.startsWith("nar") || p.startsWith("dash")) return 0.25;
  if (p.startsWith("wd") || p.includes("grid") || p.includes("cross")) return 0.35;
  return 0.5;
}

/** Blends foreground and background colors by `fgRatio` into a representative `#rrggbb`/`rgba(...)` (#1670). */
export function blendColors(fgColor: string, bgColor: string, fgRatio: number): string {
  const t = clamp01(fgRatio);
  const [fr, fg, fb, fa] = parseColorRgba(fgColor);
  const [br, bg, bb, ba] = parseColorRgba(bgColor);
  const r = Math.round(fr * t + br * (1 - t));
  const g = Math.round(fg * t + bg * (1 - t));
  const b = Math.round(fb * t + bb * (1 - t));
  const a = fa * t + ba * (1 - t);
  if (a < 1 - 1e-4) return `rgba(${r}, ${g}, ${b}, ${Number(clamp01(a).toFixed(4))})`;
  const hex = (v: number) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function drawPatternTile(
  tctx: CanvasRenderingContext2D,
  pattern: PptxPatternFill,
  sz: number,
): void {
  const p = pattern.preset.toLowerCase();
  tctx.fillStyle = pattern.bgColor;
  tctx.fillRect(0, 0, sz, sz);
  tctx.fillStyle = pattern.fgColor;
  tctx.strokeStyle = pattern.fgColor;
  tctx.lineWidth = p.startsWith("dk") ? 2 : 1;
  if (p.includes("horz")) {
    tctx.beginPath();
    tctx.moveTo(0, sz / 2);
    tctx.lineTo(sz, sz / 2);
    tctx.stroke();
  } else if (p.includes("vert")) {
    tctx.beginPath();
    tctx.moveTo(sz / 2, 0);
    tctx.lineTo(sz / 2, sz);
    tctx.stroke();
  } else if (p.includes("dndiag")) {
    tctx.beginPath();
    tctx.moveTo(0, 0);
    tctx.lineTo(sz, sz);
    tctx.stroke();
  } else if (p.includes("updiag")) {
    tctx.beginPath();
    tctx.moveTo(0, sz);
    tctx.lineTo(sz, 0);
    tctx.stroke();
  } else if (p.includes("grid") || p.includes("cross")) {
    tctx.beginPath();
    tctx.moveTo(0, sz / 2);
    tctx.lineTo(sz, sz / 2);
    tctx.moveTo(sz / 2, 0);
    tctx.lineTo(sz / 2, sz);
    tctx.stroke();
  } else {
    // Dot / checkerboard density for `pct*` and miscellaneous presets.
    const ratio = parsePatternFgRatio(p);
    drawDensityDots(tctx, ratio, sz);
  }
}

const BAYER_CELLS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [2, 2],
  [0, 2],
  [2, 0],
  [1, 1],
  [3, 3],
  [1, 3],
  [3, 1],
  [0, 1],
  [2, 3],
  [0, 3],
  [2, 1],
  [1, 0],
  [3, 2],
  [1, 2],
  [3, 0],
];

function drawDensityDots(tctx: CanvasRenderingContext2D, ratio: number, sz: number): void {
  const step = sz / 4;
  const target = Math.max(1, Math.min(16, Math.round(ratio * 16)));
  for (let i = 0; i < target; i++) {
    const cell = BAYER_CELLS[i];
    if (cell) tctx.fillRect(cell[1] * step, cell[0] * step, step, step);
  }
}

/** Builds a repeating `CanvasPattern` for `<a:pattFill>`, falling back to the blended color (#1670). */
export function resolvePatternFillStyle(
  ctx: CanvasRenderingContext2D,
  pattern: PptxPatternFill,
  fallbackColor: string,
): string | CanvasPattern {
  if (typeof ctx.createPattern !== "function" || typeof document === "undefined") {
    return fallbackColor;
  }
  const sz = 8;
  const tile = document.createElement("canvas");
  tile.width = sz;
  tile.height = sz;
  const tctx = tile.getContext("2d");
  if (!tctx) return fallbackColor;
  drawPatternTile(tctx, pattern, sz);
  return ctx.createPattern(tile, "repeat") ?? fallbackColor;
}
