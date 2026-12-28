import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  blendColors,
  hslToRgb,
  parsePatternFgRatio,
  resolveHslColor,
  resolvePresetColor,
} from "./pptx-color-utils.js";
import {
  getThemeFontScheme,
  type PptxFontScheme,
  type PptxThemeFontGroup,
  parsePptxFontScheme,
  setThemeFontScheme,
} from "./pptx-font-utils.js";
import { parseGradientPath, parseGradientTiling } from "./pptx-gradient-path.js";
import { parseDrawingPercent } from "./pptx-shape/drawing-percent.js";
import { linearToSrgb, parseScrgbChannels, srgbToLinear } from "./pptx-shape/linear-color.js";
import { type PictureTile, parseBlipFillTile } from "./pptx-shape/picture-tile.js";
import { resolveSystemColor } from "./pptx-shape/system-color.js";
import type { PptxGradientFill, PptxGradientStop, PptxPatternFill } from "./pptx-types.js";

export { getThemeFontScheme, type PptxFontScheme, type PptxThemeFontGroup };

export type PptxThemeColors = Map<string, string>;
const definedThemeSlots = new WeakMap<PptxThemeColors, ReadonlySet<string>>();

/** Returns a document-defined color rather than the synthetic fallback palette. */
export function getDefinedThemeColor(theme: PptxThemeColors, slot: string): string | undefined {
  const defined = definedThemeSlots.get(theme);
  return defined && !defined.has(slot) ? undefined : theme.get(slot);
}

const DEFAULT_THEME_COLORS: ReadonlyArray<readonly [string, string]> = [
  ["dk1", "#0f172a"],
  ["lt1", "#ffffff"],
  ["dk2", "#1e293b"],
  ["lt2", "#f1f5f9"],
  ["accent1", "#2563eb"],
  ["accent2", "#f97316"],
  ["accent3", "#10b981"],
  ["accent4", "#8b5cf6"],
  ["accent5", "#06b6d4"],
  ["accent6", "#eab308"],
  ["hlink", "#2563eb"],
  ["folhlink", "#7c3aed"],
];

function normalizeHex(val: string | null): string | null {
  if (!val) return null;
  const clean = val.trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean.toLowerCase()}` : null;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h / 6, s, l];
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

type Rgb = [number, number, number];

const modifiers = [
  "a:lumMod",
  "a:lumOff",
  "a:tint",
  "a:shade",
  "a:satMod",
  "a:satOff",
  "a:hueOff",
  "a:hueMod",
  "a:comp",
  "a:gray",
  "a:alpha",
];

function transformColor(rgb: Rgb, tag: string, amount: number): Rgb {
  const [r, g, b] = rgb;
  if (tag === "a:gray") {
    const gray = 0.22 * r + 0.72 * g + 0.06 * b;
    return [gray, gray, gray];
  }
  if (tag === "a:shade" || tag === "a:tint") {
    if (!Number.isFinite(amount)) return rgb;
    const offset = tag === "a:tint" ? 1 - amount : 0;
    const transform = (channel: number) => linearToSrgb(srgbToLinear(channel) * amount + offset);
    return [transform(r), transform(g), transform(b)];
  }
  const [h, s, l] = rgbToHsl(r, g, b);
  if (tag === "a:comp") return hslToRgb((h + 0.5) % 1, s, l);
  if (!Number.isFinite(amount)) return rgb;
  switch (tag) {
    case "a:satMod":
      return hslToRgb(h, clamp01(s * amount), l);
    case "a:satOff":
      return hslToRgb(h, clamp01(s + amount), l);
    case "a:lumMod":
      return hslToRgb(h, s, clamp01(l * amount));
    case "a:lumOff":
      return hslToRgb(h, s, clamp01(l + amount));
    case "a:hueOff":
      return hslToRgb((((h + amount) % 1) + 1) % 1, s, l);
    case "a:hueMod":
      return hslToRgb((((h * amount) % 1) + 1) % 1, s, l);
    default:
      return rgb;
  }
}

/** DrawingML operations are ordered. Hue offsets use 60,000 units per degree. */
function applyColorModifiers(base: string | Rgb, body: string) {
  let rgb: Rgb =
    typeof base === "string"
      ? [
          Number.parseInt(base.slice(1, 3), 16) / 255,
          Number.parseInt(base.slice(3, 5), 16) / 255,
          Number.parseInt(base.slice(5, 7), 16) / 255,
        ]
      : base;
  let alpha = 1;
  for (const node of matchBalancedTags(body, modifiers)) {
    const raw = getXmlAttr(node.attrs, "val") ?? "";
    const amount =
      node.tag === "a:hueOff"
        ? Number.parseFloat(raw) / 21600000
        : (parseDrawingPercent(raw) ?? Number.NaN);
    if (node.tag === "a:alpha" && Number.isFinite(amount)) alpha = amount;
    else rgb = transformColor(rgb, node.tag, amount);
  }
  const [r, g, b] = rgb;
  const r8 = Math.round(clamp01(r) * 255);
  const g8 = Math.round(clamp01(g) * 255);
  const b8 = Math.round(clamp01(b) * 255);

  if (alpha < 1 - 1e-4) {
    const a = Number(clamp01(alpha).toFixed(4));
    return `rgba(${r8}, ${g8}, ${b8}, ${a})`;
  }
  const hex = (v: number) => v.toString(16).padStart(2, "0");
  return `#${hex(r8)}${hex(g8)}${hex(b8)}`;
}

const colorMapSlots: ReadonlyArray<readonly [string, string]> = [
  ["bg1", "lt1"],
  ["tx1", "dk1"],
  ["bg2", "lt2"],
  ["tx2", "dk2"],
  ["accent1", "accent1"],
  ["accent2", "accent2"],
  ["accent3", "accent3"],
  ["accent4", "accent4"],
  ["accent5", "accent5"],
  ["accent6", "accent6"],
  ["hlink", "hlink"],
  ["folhlink", "folhlink"],
];
const sourceThemeColors = new WeakMap<PptxThemeColors, PptxThemeColors>();
const sourceSlots = new Set(DEFAULT_THEME_COLORS.map(([key]) => key));

function applyColorMap(
  raw: PptxThemeColors,
  base: PptxThemeColors,
  header: string,
  defaults: boolean,
) {
  const palette = new Map(base);
  const defined = new Set(definedThemeSlots.get(base));
  for (const [role, fallback] of colorMapSlots) {
    const target = getXmlAttr(header, role === "folhlink" ? "folHlink" : role)?.toLowerCase();
    const key = target && sourceSlots.has(target) ? target : defaults ? fallback : undefined;
    if (!key) continue;
    const color = raw.get(key);
    if (!color) continue;
    palette.set(role, color);
    if (getDefinedThemeColor(raw, key)) defined.add(role);
    else defined.delete(role);
  }
  definedThemeSlots.set(palette, defined);
  sourceThemeColors.set(palette, raw);
  setThemeFontScheme(palette, getThemeFontScheme(raw));
  return palette;
}

/** Selects slide override first, then layout override; masterClrMapping explicitly resets it. */
export function resolveSlideColorMap(master: PptxThemeColors, slideXml: string, layoutXml: string) {
  const block =
    matchTagBlocks(slideXml, "p:clrMapOvr")[0] ?? matchTagBlocks(layoutXml, "p:clrMapOvr")[0];
  if (!block || matchTagBlocks(block.body, "a:masterClrMapping").length) return null;
  const mapping = matchTagBlocks(block.body, "a:overrideClrMapping")[0];
  if (!mapping) return null;
  const theme = applyColorMap(
    sourceThemeColors.get(master) ?? master,
    master,
    mapping.header,
    false,
  );
  const key = JSON.stringify(
    colorMapSlots.map(([role]) => [theme.get(role), getDefinedThemeColor(theme, role)]),
  );
  return { theme, key };
}

/** Parses `ppt/theme/themeN.xml` `<a:clrScheme>` and master `<p:clrMap>` into a lowercase color lookup. */
export function parseThemeColors(themeXml: string, masterXml?: string): PptxThemeColors {
  const theme: PptxThemeColors = new Map(DEFAULT_THEME_COLORS);
  const defined = new Set<string>();
  definedThemeSlots.set(theme, defined);
  const scheme = matchTagBlocks(themeXml, "a:clrScheme")[0];
  if (scheme) {
    const slotPattern =
      /<a:(dk1|lt1|dk2|lt2|accent[1-6]|hlink|folHlink)\b[^>]*>([\s\S]*?)<\/a:\1>/g;
    let m = slotPattern.exec(scheme.body);
    while (m !== null) {
      const slot = (m[1] ?? "").toLowerCase();
      const body = m[2] ?? "";
      const hex = resolveNonSchemeColor(body);
      if (hex) {
        theme.set(slot, hex);
        defined.add(slot);
      }
      m = slotPattern.exec(scheme.body);
    }
  }
  const masterMap = masterXml ? matchTagBlocks(masterXml, "p:clrMap")[0]?.header : undefined;
  setThemeFontScheme(theme, parsePptxFontScheme(themeXml));
  return applyColorMap(theme, theme, masterMap ?? "", true);
}

function resolveNonSchemeColor(xml: string): string | null {
  const srgb = matchTagBlocks(xml, "a:srgbClr")[0];
  const srgbHex = normalizeHex(srgb ? getXmlAttr(srgb.header, "val") : null);
  if (srgb && srgbHex) return applyColorModifiers(srgbHex, srgb.body);
  const sys = matchTagBlocks(xml, "a:sysClr")[0];
  const sysHex = sys
    ? (normalizeHex(getXmlAttr(sys.header, "lastClr")) ??
      resolveSystemColor(getXmlAttr(sys.header, "val")))
    : null;
  if (sys && sysHex) return applyColorModifiers(sysHex, sys.body);
  const prst = matchTagBlocks(xml, "a:prstClr")[0];
  const prstHex = prst ? resolvePresetColor(getXmlAttr(prst.header, "val")) : null;
  if (prst && prstHex) return applyColorModifiers(prstHex, prst.body);
  const hsl = matchTagBlocks(xml, "a:hslClr")[0];
  const hslHex = hsl
    ? resolveHslColor(
        getXmlAttr(hsl.header, "hue"),
        getXmlAttr(hsl.header, "sat"),
        getXmlAttr(hsl.header, "lum"),
      )
    : null;
  if (hsl && hslHex) return applyColorModifiers(hslHex, hsl.body);
  const scrgb = matchTagBlocks(xml, "a:scrgbClr")[0];
  const scrgbChannels = scrgb
    ? parseScrgbChannels(
        getXmlAttr(scrgb.header, "r"),
        getXmlAttr(scrgb.header, "g"),
        getXmlAttr(scrgb.header, "b"),
      )
    : null;
  return scrgb && scrgbChannels ? applyColorModifiers(scrgbChannels, scrgb.body) : null;
}

/** Resolves `srgbClr`, `schemeClr`, `sysClr`, `prstClr`, `hslClr`, or `scrgbClr` with modifiers (#1456, #1572, #1668). */
export function resolveDrawingColor(xml: string, theme: PptxThemeColors): string | null {
  const scheme = matchTagBlocks(xml, "a:schemeClr")[0];
  const srgb = matchTagBlocks(xml, "a:srgbClr")[0];
  if (srgb) {
    const srgbHex = normalizeHex(getXmlAttr(srgb.header, "val"));
    if (srgbHex) return applyColorModifiers(srgbHex, srgb.body);
  }
  const schemeVal = scheme ? getXmlAttr(scheme.header, "val")?.toLowerCase() : null;
  if (scheme && schemeVal) {
    const mapped = theme.get(schemeVal);
    if (mapped) return applyColorModifiers(mapped, scheme.body);
  }
  return resolveNonSchemeColor(xml);
}

/** Extracts `<a:pattFill prst="...">` foreground/background colors and blended fallback (#1670). */
export function parsePatternFill(
  xml: string,
  theme: PptxThemeColors,
): { pattern: PptxPatternFill; blendedColor: string } | null {
  const patt = matchTagBlocks(xml, "a:pattFill")[0];
  if (!patt) return null;
  const preset = getXmlAttr(patt.header, "prst") ?? "pct50";
  const fgBlock = matchTagBlocks(patt.body, "a:fgClr")[0];
  const bgBlock = matchTagBlocks(patt.body, "a:bgClr")[0];
  const fgColor =
    (fgBlock ? resolveDrawingColor(fgBlock.body, theme) : null) ?? theme.get("dk1") ?? "#0f172a";
  const bgColor =
    (bgBlock ? resolveDrawingColor(bgBlock.body, theme) : null) ?? theme.get("lt1") ?? "#ffffff";
  return {
    pattern: { preset, fgColor, bgColor },
    blendedColor: blendColors(fgColor, bgColor, parsePatternFgRatio(preset)),
  };
}

/** Extracts `<a:gradFill>` stops and linear angle (#1456). */
export function parseGradientFill(xml: string, theme: PptxThemeColors): PptxGradientFill | null {
  const grad = matchTagBlocks(xml, "a:gradFill")[0];
  if (!grad) return null;
  const stops: PptxGradientStop[] = [];
  for (const gs of matchTagBlocks(grad.body, "a:gs")) {
    const pos = parseDrawingPercent(getXmlAttr(gs.header, "pos")) ?? 0;
    const color = resolveDrawingColor(gs.body, theme);
    if (color) stops.push({ pos: clamp01(pos), color });
  }
  if (stops.length === 0) return null;
  stops.sort((a, b) => a.pos - b.pos);
  const lin = matchTagBlocks(grad.body, "a:lin")[0];
  const angRaw = lin ? getXmlAttr(lin.header, "ang") : null;
  const angNum = angRaw !== null ? Number.parseFloat(angRaw) : 0;
  const angleDeg = Number.isFinite(angNum) ? angNum / 60000 : 0;
  return {
    angleDeg,
    stops,
    ...parseGradientPath(grad.body),
    ...parseGradientTiling(grad.header, grad.body),
  };
}

/** Extracts `<a:blip r:embed="..."/>` media path from a fragment containing `<a:blipFill>` (#1475). */
export function parseBlipFillImagePath(
  xml: string,
  rels: ReadonlyMap<string, string> | undefined,
): string | undefined {
  if (!rels) return undefined;
  const blipFill = matchTagBlocks(xml, "a:blipFill")[0];
  if (!blipFill) return undefined;
  const blip = matchTagBlocks(blipFill.body, "a:blip")[0];
  const rId = blip ? getXmlAttr(blip.header, "r:embed") : null;
  return rId ? rels.get(rId) : undefined;
}

export interface PptxBackgroundStyle {
  color?: string;
  gradient?: PptxGradientFill;
  imagePath?: string;
  imageTile?: PictureTile;
}

/** Extracts slide/layout/master background solid color, gradient, or picture fill (#1456, #1475). */
export function parseSlideBackgroundRich(
  xml: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): PptxBackgroundStyle | null {
  const bg = matchTagBlocks(xml, "p:bg")[0];
  if (!bg) return null;
  const bgPr = matchTagBlocks(bg.body, "p:bgPr")[0];
  if (bgPr) {
    if (matchTagBlocks(bgPr.body, "a:noFill").length > 0) return null;
    const imagePath = parseBlipFillImagePath(bgPr.body, rels);
    if (imagePath) return { imagePath, imageTile: parseBlipFillTile(bgPr.body) };
    const solid = matchTagBlocks(bgPr.body, "a:solidFill")[0];
    if (solid) {
      const color = resolveDrawingColor(solid.body, theme);
      return color ? { color } : null;
    }
    const gradient = parseGradientFill(bgPr.body, theme);
    if (gradient) return { color: gradient.stops[0]?.color, gradient };
    const patt = parsePatternFill(bgPr.body, theme);
    if (patt) return { color: patt.blendedColor };
  }
  const bgRef = matchTagBlocks(bg.body, "p:bgRef")[0];
  if (bgRef) {
    const color = resolveDrawingColor(bgRef.body, theme);
    return color ? { color } : null;
  }
  return null;
}

/** Extracts slide/layout/master background color, returning `null` when absent so callers can cascade. */
export function parseSlideBackground(xml: string, theme: PptxThemeColors): string | null {
  return parseSlideBackgroundRich(xml, theme)?.color ?? null;
}
