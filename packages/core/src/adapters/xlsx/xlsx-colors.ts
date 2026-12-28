import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";

export const DEFAULT_THEME_SLOTS = [
  "#ffffff",
  "#000000",
  "#e7e6e6",
  "#44546a",
  "#4472c4",
  "#ed7d31",
  "#a5a5a5",
  "#ffc000",
  "#5b9bd5",
  "#70ad47",
  "#0563c1",
  "#954f72",
];

/** ECMA-376 §18.8.27 standard 66-entry indexed color palette (`0..63`, plus system fg/bg `64..65`). */
export const STANDARD_INDEXED_COLORS: readonly string[] = [
  "#000000",
  "#ffffff",
  "#ff0000",
  "#00ff00",
  "#0000ff",
  "#ffff00",
  "#ff00ff",
  "#00ffff",
  "#000000",
  "#ffffff",
  "#ff0000",
  "#00ff00",
  "#0000ff",
  "#ffff00",
  "#ff00ff",
  "#00ffff",
  "#800000",
  "#008000",
  "#000080",
  "#808000",
  "#800080",
  "#008080",
  "#c0c0c0",
  "#808080",
  "#9999ff",
  "#993366",
  "#ffffcc",
  "#ccffff",
  "#660066",
  "#ff8080",
  "#0066cc",
  "#ccccff",
  "#000080",
  "#ff00ff",
  "#ffff00",
  "#00ffff",
  "#800080",
  "#800000",
  "#008080",
  "#0000ff",
  "#00ccff",
  "#ccffff",
  "#ccffcc",
  "#ffff99",
  "#99ccff",
  "#ff99cc",
  "#cc99ff",
  "#ffcc99",
  "#3366ff",
  "#33cccc",
  "#99cc00",
  "#ffcc00",
  "#ff9900",
  "#ff6600",
  "#666699",
  "#969696",
  "#003366",
  "#339966",
  "#003300",
  "#333300",
  "#993300",
  "#993366",
  "#333399",
  "#333333",
  "#000000",
  "#ffffff",
];

const NAMED_NUMFMT_COLORS: Readonly<Record<string, string>> = {
  black: "#000000",
  white: "#ffffff",
  red: "#ff0000",
  green: "#008000",
  blue: "#0000ff",
  yellow: "#ffff00",
  magenta: "#ff00ff",
  cyan: "#00ffff",
};

/** Normalizes 6-char RGB or 8-char ARGB hex ignoring leading alpha byte (#671 openpyxl compat). */
export function normalizeArgb(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const clean = raw.replace(/^#/, "").trim();
  const rgb = clean.length === 8 ? clean.slice(2) : clean;
  return /^[0-9a-fA-F]{6}$/.test(rgb) ? `#${rgb.toLowerCase()}` : undefined;
}

export function applyTint(hex: string, tint: number): string {
  if (!Number.isFinite(tint) || tint === 0) return hex;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  const adj = (c: number) =>
    Math.max(0, Math.min(255, Math.round(tint < 0 ? c * (1 + tint) : c + (255 - c) * tint)));
  return `#${adj(r).toString(16).padStart(2, "0")}${adj(g).toString(16).padStart(2, "0")}${adj(b).toString(16).padStart(2, "0")}`;
}

export function parseXlsxThemeSlots(themeXml?: string): string[] {
  const slots = [...DEFAULT_THEME_SLOTS];
  const scheme = themeXml ? matchTagBlocks(themeXml, "a:clrScheme")[0] : undefined;
  if (!scheme) return slots;
  const order = [
    "lt1",
    "dk1",
    "lt2",
    "dk2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
    "hlink",
    "folHlink",
  ];
  order.forEach((name, idx) => {
    const tag = matchTagBlocks(scheme.body, `a:${name}`)[0];
    if (!tag) return;
    const srgb = matchTagBlocks(tag.body, "a:srgbClr")[0];
    const sys = matchTagBlocks(tag.body, "a:sysClr")[0];
    const hex =
      normalizeArgb(srgb ? getXmlAttr(srgb.header, "val") : null) ??
      normalizeArgb(sys ? getXmlAttr(sys.header, "lastClr") : null);
    if (hex) slots[idx] = hex;
  });
  return slots;
}

/** Parses custom `<colors><indexedColors><rgbColor rgb="..."/></indexedColors></colors>` overrides (#1453). */
export function parseIndexedColors(stylesXml: string): string[] {
  const palette = [...STANDARD_INDEXED_COLORS];
  const colorsBlock = matchTagBlocks(stylesXml, "colors")[0];
  if (!colorsBlock) return palette;
  const indexedBlock = matchTagBlocks(colorsBlock.body, "indexedColors")[0];
  if (!indexedBlock) return palette;
  const entries = matchTagBlocks(indexedBlock.body, "rgbColor");
  entries.forEach((entry, idx) => {
    const hex = normalizeArgb(getXmlAttr(entry.header, "rgb"));
    if (hex) palette[idx] = hex;
  });
  return palette;
}

export function resolveColorTag(
  header: string | undefined,
  themeSlots: string[],
  indexedColors: readonly string[] = STANDARD_INDEXED_COLORS,
): string | undefined {
  if (!header) return undefined;
  const rgb = normalizeArgb(getXmlAttr(header, "rgb"));
  if (rgb) return rgb;
  const themeRaw = getXmlAttr(header, "theme");
  if (themeRaw !== null) {
    const base = themeSlots[Number.parseInt(themeRaw, 10)];
    if (base) {
      const tintRaw = getXmlAttr(header, "tint");
      return tintRaw ? applyTint(base, Number.parseFloat(tintRaw)) : base;
    }
  }
  const indexedRaw = getXmlAttr(header, "indexed");
  return indexedRaw !== null ? indexedColors[Number.parseInt(indexedRaw, 10)] : undefined;
}

function resolveBracketColor(
  rawInner: string,
  indexedColors: readonly string[],
): string | undefined {
  const inner = rawInner.trim().toLowerCase();
  const named = NAMED_NUMFMT_COLORS[inner];
  if (named) return named;
  const colorN = /^color(\d{1,2})$/.exec(inner);
  if (!colorN?.[1]) return undefined;
  const n = Number.parseInt(colorN[1], 10);
  return n >= 1 && n <= 56 ? indexedColors[n + 7] : undefined;
}

export function blendHexColors(fg: string, bg: string, fgWeight: number): string {
  const w = Math.max(0, Math.min(1, fgWeight));
  const rf = Number.parseInt(fg.slice(1, 3), 16);
  const gf = Number.parseInt(fg.slice(3, 5), 16);
  const bf = Number.parseInt(fg.slice(5, 7), 16);
  const rb = Number.parseInt(bg.slice(1, 3), 16);
  const gb = Number.parseInt(bg.slice(3, 5), 16);
  const bb = Number.parseInt(bg.slice(5, 7), 16);
  const mix = (a: number, b: number) =>
    Math.max(0, Math.min(255, Math.round(a * w + b * (1 - w))))
      .toString(16)
      .padStart(2, "0");
  return `#${mix(rf, rb)}${mix(gf, gb)}${mix(bf, bb)}`;
}

const PATTERN_WEIGHTS: Readonly<Record<string, number>> = {
  darkgray: 0.75,
  mediumgray: 0.5,
  darkgrid: 0.5,
  darkhorizontal: 0.45,
  darkvertical: 0.45,
  darkdown: 0.45,
  darkup: 0.45,
  darktrellis: 0.45,
  lightgray: 0.25,
  lighthorizontal: 0.22,
  lightvertical: 0.22,
  lightdown: 0.22,
  lightup: 0.22,
  lightgrid: 0.22,
  lighttrellis: 0.22,
  gray125: 0.125,
  gray0625: 0.0625,
};

/** Resolves solid or patterned XLSX fill to a hex color while keeping uncolored default `gray125` transparent (#1695, #1733). */
export function resolvePatternFillColor(
  patType: string,
  fg: string | undefined,
  bg: string | undefined,
): string | undefined {
  if (patType === "none") return undefined;
  if (!patType || patType === "solid") return fg ?? (patType === "solid" ? bg : undefined);
  // Excel's built-in fill #1 is <patternFill patternType="gray125"/> with no colors — keep transparent.
  if (!fg && !bg) return undefined;
  const weight = PATTERN_WEIGHTS[patType] ?? 0.35;
  return blendHexColors(fg ?? "#000000", bg ?? "#ffffff", weight);
}

function pathBox(header: string) {
  const side = (name: string) => {
    const value = Number.parseFloat(getXmlAttr(header, name) ?? "0");
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  };
  return { left: side("left"), right: side("right"), top: side("top"), bottom: side("bottom") };
}

/** Parses OOXML `<gradientFill>` into representative fill color and stop list (#1695, #1733). */
export function parseXlsxGradientFill(
  body: string,
  themeSlots: string[],
  indexedColors: readonly string[],
): { fill?: string; gradientFill?: import("./xlsx-types.js").XlsxGradientFill } | undefined {
  const grad = matchTagBlocks(body, "gradientFill")[0];
  if (!grad) return undefined;
  const degreeRaw = Number.parseFloat(getXmlAttr(grad.header, "degree") ?? "0");
  const degree = Number.isFinite(degreeRaw) ? degreeRaw : 0;
  const path = getXmlAttr(grad.header, "type") === "path" ? pathBox(grad.header) : undefined;
  const stops: Array<{ position: number; color: string }> = [];
  for (const stop of matchTagBlocks(grad.body, "stop")) {
    const posRaw = Number.parseFloat(getXmlAttr(stop.header, "position") ?? "0");
    const colorTag = matchTagBlocks(stop.body, "color")[0];
    const color = resolveColorTag(colorTag?.header, themeSlots, indexedColors);
    if (color) {
      stops.push({
        position: Number.isFinite(posRaw) ? Math.max(0, Math.min(1, posRaw)) : 0,
        color,
      });
    }
  }
  if (stops.length === 0) return undefined;
  stops.sort((a, b) => a.position - b.position);
  const firstColor = stops[0]?.color;
  return {
    ...(firstColor ? { fill: firstColor } : {}),
    ...(stops.length >= 2 ? { gradientFill: { degree, stops, ...(path && { path }) } } : {}),
  };
}

/** Extracts `[Red]`, `[Blue]`, `[ColorN]`, etc. from a selected Excel format section (#1593). */
export function extractNumFmtColor(
  section: string,
  indexedColors: readonly string[] = STANDARD_INDEXED_COLORS,
): string | undefined {
  let i = 0;
  while (i < section.length) {
    const ch = section[i] ?? "";
    if (ch === '"') {
      const end = section.indexOf('"', i + 1);
      i = end >= 0 ? end + 1 : section.length;
      continue;
    }
    if (ch === "[") {
      const end = section.indexOf("]", i + 1);
      if (end < 0) break;
      const color = resolveBracketColor(section.slice(i + 1, end), indexedColors);
      if (color) return color;
      i = end + 1;
      continue;
    }
    i += 1;
  }
  return undefined;
}
