import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";

export type PptxThemeColors = Map<string, string>;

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

function parseColorMap(masterXml: string | undefined, theme: PptxThemeColors): void {
  const defaults: ReadonlyArray<readonly [string, string]> = [
    ["bg1", "lt1"],
    ["tx1", "dk1"],
    ["bg2", "lt2"],
    ["tx2", "dk2"],
  ];
  const clrMap = masterXml ? matchTagBlocks(masterXml, "p:clrMap")[0] : undefined;
  for (const [alias, fallbackTarget] of defaults) {
    const mapped = clrMap
      ? (getXmlAttr(clrMap.header, alias)?.toLowerCase() ?? fallbackTarget)
      : fallbackTarget;
    const resolved = theme.get(mapped) ?? theme.get(fallbackTarget);
    if (resolved) theme.set(alias, resolved);
  }
}

/** Parses `ppt/theme/theme1.xml` `<a:clrScheme>` and master `<p:clrMap>` into a lowercase color lookup. */
export function parseThemeColors(themeXml: string, masterXml?: string): PptxThemeColors {
  const theme: PptxThemeColors = new Map(DEFAULT_THEME_COLORS);
  const scheme = matchTagBlocks(themeXml, "a:clrScheme")[0];
  if (scheme) {
    const slotPattern =
      /<a:(dk1|lt1|dk2|lt2|accent[1-6]|hlink|folHlink)\b[^>]*>([\s\S]*?)<\/a:\1>/g;
    let m = slotPattern.exec(scheme.body);
    while (m !== null) {
      const slot = (m[1] ?? "").toLowerCase();
      const body = m[2] ?? "";
      const srgb = matchTagBlocks(body, "a:srgbClr")[0];
      const sys = matchTagBlocks(body, "a:sysClr")[0];
      const hex =
        normalizeHex(srgb ? getXmlAttr(srgb.header, "val") : null) ??
        normalizeHex(sys ? getXmlAttr(sys.header, "lastClr") : null);
      if (hex) theme.set(slot, hex);
      m = slotPattern.exec(scheme.body);
    }
  }
  parseColorMap(masterXml, theme);
  return theme;
}

/** Resolves `<a:srgbClr>`, `<a:schemeClr>`, or `<a:sysClr>` inside an XML fragment using the theme. */
export function resolveDrawingColor(xml: string, theme: PptxThemeColors): string | null {
  const srgb = matchTagBlocks(xml, "a:srgbClr")[0];
  const srgbHex = normalizeHex(srgb ? getXmlAttr(srgb.header, "val") : null);
  if (srgbHex) return srgbHex;
  const scheme = matchTagBlocks(xml, "a:schemeClr")[0];
  const schemeVal = scheme ? getXmlAttr(scheme.header, "val")?.toLowerCase() : null;
  if (schemeVal) {
    const mapped = theme.get(schemeVal);
    if (mapped) return mapped;
  }
  const sys = matchTagBlocks(xml, "a:sysClr")[0];
  return normalizeHex(sys ? getXmlAttr(sys.header, "lastClr") : null);
}

/** Extracts slide/layout/master background color, returning `null` when absent so callers can cascade. */
export function parseSlideBackground(xml: string, theme: PptxThemeColors): string | null {
  const bg = matchTagBlocks(xml, "p:bg")[0];
  if (!bg) return null;
  const bgPr = matchTagBlocks(bg.body, "p:bgPr")[0];
  if (bgPr) {
    if (matchTagBlocks(bgPr.body, "a:noFill").length > 0) return null;
    const solid = matchTagBlocks(bgPr.body, "a:solidFill")[0];
    if (solid) return resolveDrawingColor(solid.body, theme);
    const grad = matchTagBlocks(bgPr.body, "a:gradFill")[0];
    if (grad) {
      const stop = matchTagBlocks(grad.body, "a:gs")[0];
      if (stop) return resolveDrawingColor(stop.body, theme);
    }
  }
  const bgRef = matchTagBlocks(bg.body, "p:bgRef")[0];
  if (bgRef) return resolveDrawingColor(bgRef.body, theme);
  return null;
}
