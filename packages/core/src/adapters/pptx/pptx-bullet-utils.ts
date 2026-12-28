import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxParagraph } from "./pptx-types.js";

const WINGDINGS_MAP = new Map<number, string>([
  [0x2d, "−"],
  [0x6c, "●"],
  [0x6d, "○"],
  [0x6e, "■"],
  [0x6f, "□"],
  [0x70, "▢"],
  [0x71, "❑"],
  [0x72, "❒"],
  [0x73, "◆"],
  [0x74, "◇"],
  [0x75, "◆"],
  [0x76, "❖"],
  [0x77, "◆"],
  [0x78, "⌧"],
  [0x9f, "•"],
  [0xa0, "•"],
  [0xa1, "○"],
  [0xa2, "•"],
  [0xa7, "▪"],
  [0xa8, "◻"],
  [0xab, "★"],
  [0xb7, "•"],
  [0xd7, "✗"],
  [0xd8, "➢"],
  [0xe0, "➔"],
  [0xe8, "➔"],
  [0xf0, "⇨"],
  [0xfb, "✗"],
  [0xfc, "✓"],
  [0xfd, "☒"],
  [0xfe, "☑"],
]);

const WINGDINGS_2_MAP = new Map<number, string>([
  [0x4f, "✗"],
  [0x50, "✓"],
  [0x51, "☒"],
  [0x52, "☑"],
  [0xa1, "●"],
  [0xa2, "▪"],
  [0xa3, "■"],
  [0xa4, "□"],
  [0xa5, "▢"],
  [0xa6, "○"],
  [0xab, "★"],
  [0xaf, "◆"],
  [0xb2, "•"],
]);

const WINGDINGS_3_MAP = new Map<number, string>([
  [0x61, "←"],
  [0x62, "→"],
  [0x63, "↑"],
  [0x64, "↓"],
  [0x67, "➔"],
  [0x68, "➜"],
  [0x6c, "▸"],
  [0x6d, "◂"],
  [0x6e, "▴"],
  [0x6f, "▾"],
  [0x70, "▲"],
  [0x71, "▼"],
  [0x74, "◀"],
  [0x75, "▶"],
]);

const SYMBOL_MAP = new Map<number, string>([
  [0x2d, "−"],
  [0x6f, "◦"],
  [0xa7, "♣"],
  [0xa8, "♦"],
  [0xa9, "♥"],
  [0xaa, "♠"],
  [0xae, "→"],
  [0xb4, "×"],
  [0xb7, "•"],
  [0xbe, "—"],
  [0xdc, "⇔"],
  [0xdd, "⇑"],
  [0xde, "⇒"],
  [0xdf, "⇓"],
]);

const WEBDINGS_MAP = new Map<number, string>([
  [0x33, "◂"],
  [0x34, "▸"],
  [0x35, "▴"],
  [0x36, "▾"],
  [0x3c, "○"],
  [0x3d, "●"],
  [0x61, "✓"],
  [0x63, "□"],
  [0x67, "■"],
  [0x6e, "●"],
  [0x72, "✗"],
]);

const SYMBOL_FONT_TABLES = new Map<string, ReadonlyMap<number, string>>([
  ["wingdings", WINGDINGS_MAP],
  ["wingdings 2", WINGDINGS_2_MAP],
  ["wingdings 3", WINGDINGS_3_MAP],
  ["symbol", SYMBOL_MAP],
  ["symbol mt", SYMBOL_MAP],
  ["webdings", WEBDINGS_MAP],
]);

export interface PptxBulletStyleProps {
  listMarker?: string;
  buNone?: boolean;
  buAutoNum?: string;
  buFont?: string;
  buFontTx?: boolean;
  buCharRaw?: string;
  buClr?: string;
  buClrTx?: boolean;
  buSzPct?: number;
  buSzPts?: number;
  buSzTx?: boolean;
  bulletImagePath?: string;
  bulletWarning?: string;
  /** The relationship id of a picture bullet read before its part's relationships were known. */
  bulletEmbed?: string;
}

const MIN_BU_SZ_PCT = 0.25;
const MAX_BU_SZ_PCT = 4.0;
const MIN_BU_SZ_PTS = 1;
const MAX_BU_SZ_PTS = 4000;
const UNRESOLVED_BLIP_WARNING =
  "PPTX picture bullet (a:buBlip) could not be resolved; using fallback bullet.";
const EXTERNAL_URL_RE = /^[a-z][a-z0-9+.-]*:/i;

function normalizeBulletFont(buFont?: string): string {
  return (buFont ?? "").trim().toLowerCase();
}

/** Returns true if `buFont` names a symbol/dingbat font whose code points do not map directly to Unicode (#1667). */
export function isSymbolBulletFont(buFont?: string): boolean {
  return SYMBOL_FONT_TABLES.has(normalizeBulletFont(buFont));
}

/** Maps Wingdings/Symbol/Webdings bullet characters to Unicode glyphs, falling back to `•` when unmapped (#1667). */
export function mapSymbolBulletChar(rawChar: string, buFont?: string): string {
  if (!rawChar) return "•";
  const cp = rawChar.codePointAt(0) ?? 0;
  const table = SYMBOL_FONT_TABLES.get(normalizeBulletFont(buFont));
  if (table) {
    const normalized = cp >= 0xf000 && cp <= 0xf0ff ? cp - 0xf000 : cp;
    return table.get(normalized) ?? table.get(cp) ?? "•";
  }
  return cp >= 0xe000 && cp <= 0xf8ff ? "•" : rawChar;
}

/**
 * A shape's list style is read without relationships; its picture bullet is looked up with the
 * slide's when a paragraph uses the level (#3455).
 */
export function resolveInheritedBlip<T extends PptxBulletStyleProps>(
  style: T,
  rels?: ReadonlyMap<string, string>,
): T {
  const target = style.bulletEmbed ? rels?.get(style.bulletEmbed) : undefined;
  if (!target || EXTERNAL_URL_RE.test(target)) return style;
  return { ...style, bulletImagePath: target, bulletWarning: undefined };
}

/** Resolves `<a:buBlip>` image target via slide/master/layout relationships (#1682). */
export function resolveBulletBlipPath(
  buBlipBody: string,
  rels?: ReadonlyMap<string, string>,
): { imagePath?: string; warning?: string } {
  const blip = matchTagBlocks(buBlipBody, "a:blip")[0];
  if (!blip) return { warning: UNRESOLVED_BLIP_WARNING };
  const rEmbed = getXmlAttr(blip.header, "r:embed");
  if (!rEmbed) return { warning: UNRESOLVED_BLIP_WARNING };
  const target = rels?.get(rEmbed);
  if (!target || EXTERNAL_URL_RE.test(target)) return { warning: UNRESOLVED_BLIP_WARNING };
  return { imagePath: target };
}

function parseBulletSizePct(body: string): number | undefined {
  const blk = matchTagBlocks(body, "a:buSzPct")[0];
  if (!blk) return undefined;
  const raw = Number.parseInt(getXmlAttr(blk.header, "val") ?? "", 10);
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  return Math.min(MAX_BU_SZ_PCT, Math.max(MIN_BU_SZ_PCT, raw / 100000));
}

function parseBulletSizePts(body: string): number | undefined {
  const blk = matchTagBlocks(body, "a:buSzPts")[0];
  if (!blk) return undefined;
  const raw = Number.parseInt(getXmlAttr(blk.header, "val") ?? "", 10);
  if (!Number.isFinite(raw) || raw <= 0) return undefined;
  return Math.min(MAX_BU_SZ_PTS, Math.max(MIN_BU_SZ_PTS, raw / 100));
}

function parseBulletColorAndSize(body: string, theme: PptxThemeColors): PptxBulletStyleProps {
  const out: PptxBulletStyleProps = {};
  if (matchTagBlocks(body, "a:buClrTx").length > 0) {
    out.buClrTx = true;
  } else {
    const buClr = matchTagBlocks(body, "a:buClr")[0];
    const color = buClr ? resolveDrawingColor(buClr.body, theme) : null;
    if (color) out.buClr = color;
  }
  if (matchTagBlocks(body, "a:buSzTx").length > 0) {
    out.buSzTx = true;
  } else {
    const pts = parseBulletSizePts(body);
    const pct = pts === undefined ? parseBulletSizePct(body) : undefined;
    if (pts !== undefined) out.buSzPts = pts;
    else if (pct !== undefined) out.buSzPct = pct;
  }
  return out;
}

/** A picture bullet; without relationships its id is kept for `resolveInheritedBlip`. */
function pictureBulletProps(
  body: string,
  rels?: ReadonlyMap<string, string>,
): PptxBulletStyleProps {
  const resolved = resolveBulletBlipPath(body, rels);
  const embed = getXmlAttr(matchTagBlocks(body, "a:blip")[0]?.header ?? "", "r:embed");
  return {
    listMarker: "•",
    ...(resolved.imagePath ? { bulletImagePath: resolved.imagePath } : {}),
    ...(resolved.warning ? { bulletWarning: resolved.warning } : {}),
    ...(resolved.warning && embed && !rels ? { bulletEmbed: embed } : {}),
  };
}

/** Parses bullet font, color, size, char, blip, autoNum, and buNone from `<a:pPr>` or `<a:lvlNpPr>` (#1667, #1675, #1682). */
export function parseBulletStyleProps(
  body: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): PptxBulletStyleProps {
  const out: PptxBulletStyleProps = parseBulletColorAndSize(body, theme);
  if (matchTagBlocks(body, "a:buFontTx").length > 0) {
    out.buFontTx = true;
  } else {
    const buFont = matchTagBlocks(body, "a:buFont")[0];
    const typeface = buFont ? getXmlAttr(buFont.header, "typeface")?.trim() : "";
    if (typeface) out.buFont = typeface;
  }
  if (matchTagBlocks(body, "a:buNone").length > 0) {
    out.buNone = true;
    return out;
  }
  const buBlip = matchTagBlocks(body, "a:buBlip")[0];
  if (buBlip) return { ...out, ...pictureBulletProps(buBlip.body, rels) };
  const buChar = matchTagBlocks(body, "a:buChar")[0];
  if (buChar) {
    const ch = getXmlAttr(buChar.header, "char") ?? "";
    out.buCharRaw = ch;
    out.listMarker = mapSymbolBulletChar(ch, out.buFontTx ? undefined : out.buFont);
    return out;
  }
  const buAuto = matchTagBlocks(body, "a:buAutoNum")[0];
  if (buAuto) {
    out.buAutoNum = getXmlAttr(buAuto.header, "type") ?? "arabicPeriod";
  }
  return out;
}

function applyColorSizeOverride(out: PptxBulletStyleProps, override: PptxBulletStyleProps): void {
  if (override.buClrTx) {
    out.buClr = undefined;
    out.buClrTx = true;
  } else if (override.buClr) {
    out.buClr = override.buClr;
    out.buClrTx = undefined;
  }
  if (override.buSzTx) {
    out.buSzPct = undefined;
    out.buSzPts = undefined;
    out.buSzTx = true;
  } else if (override.buSzPts !== undefined) {
    out.buSzPts = override.buSzPts;
    out.buSzPct = undefined;
    out.buSzTx = undefined;
  } else if (override.buSzPct !== undefined) {
    out.buSzPct = override.buSzPct;
    out.buSzPts = undefined;
    out.buSzTx = undefined;
  }
}

function applyMarkerOverride(out: PptxBulletStyleProps, override: PptxBulletStyleProps): void {
  if (override.buNone) {
    out.listMarker = undefined;
    out.buAutoNum = undefined;
    out.buCharRaw = undefined;
    out.bulletImagePath = undefined;
    out.bulletWarning = undefined;
  } else if (override.bulletImagePath || override.bulletWarning || override.buAutoNum) {
    out.buCharRaw = undefined;
    if (override.buAutoNum) {
      out.bulletImagePath = undefined;
      out.bulletWarning = undefined;
    }
  } else if (override.buCharRaw !== undefined) {
    out.bulletImagePath = undefined;
    out.bulletWarning = undefined;
    out.listMarker = mapSymbolBulletChar(override.buCharRaw, out.buFontTx ? undefined : out.buFont);
  } else if (out.buCharRaw !== undefined) {
    out.listMarker = mapSymbolBulletChar(out.buCharRaw, out.buFontTx ? undefined : out.buFont);
  }
}

/** Merges inherited and overriding bullet properties, honoring `*Tx` resets and re-mapping symbol chars (#1667, #1675, #1682). */
export function mergeBulletStyleProps<T extends PptxBulletStyleProps>(base: T, override: T): T {
  const out: T = { ...base, ...override };
  applyColorSizeOverride(out, override);
  if (override.buFontTx) {
    out.buFont = undefined;
    out.buFontTx = true;
  } else if (override.buFont) {
    out.buFont = override.buFont;
    out.buFontTx = undefined;
  }
  applyMarkerOverride(out, override);
  return out;
}

/** Extracts paragraph marker fields (`listMarker`, `bulletImagePath`, `warning`) from parsed bullet props. */
export function toPptxBulletResult(props: PptxBulletStyleProps): {
  listMarker?: string;
  bulletImagePath?: string;
  warning?: string;
} {
  return {
    ...(props.listMarker ? { listMarker: props.listMarker } : {}),
    ...(props.bulletImagePath ? { bulletImagePath: props.bulletImagePath } : {}),
    ...(props.bulletWarning ? { warning: props.bulletWarning } : {}),
  };
}

/** Resolves effective bullet color and font size for a paragraph after inheritance (#1675). */
export function resolveParagraphBulletAppearance(
  own: PptxBulletStyleProps,
  inherited: PptxBulletStyleProps,
  refFontSize: number,
  fontScale: number,
): { bulletColor?: string; bulletFontSize?: number } {
  const merged = mergeBulletStyleProps(inherited, own);
  const bulletColor = merged.buClrTx ? undefined : merged.buClr;
  let bulletFontSize: number | undefined;
  if (!merged.buSzTx) {
    if (merged.buSzPts !== undefined) bulletFontSize = merged.buSzPts * fontScale;
    else if (merged.buSzPct !== undefined) bulletFontSize = refFontSize * merged.buSzPct;
  }
  return {
    ...(bulletColor ? { bulletColor } : {}),
    ...(bulletFontSize !== undefined ? { bulletFontSize } : {}),
  };
}

/** Computes reserved horizontal space for a bullet/number/picture marker (#1675, #1682). */
export function measurePptxBulletOffset(
  para: Pick<PptxParagraph, "listMarker" | "bulletImagePath" | "bulletFontSize" | "fontSize">,
  measure: (text: string, fontSize: number, bold: boolean) => number,
): number {
  if (!para.listMarker) return 0;
  const sz = para.bulletFontSize ?? para.fontSize;
  return Math.max(14, para.bulletImagePath ? sz * 1.15 : measure(`${para.listMarker} `, sz, false));
}

/** Extracts bullet rendering metadata for the first laid-out line of a paragraph (#1675, #1682). */
export function pickPptxLineBulletFields(
  para: Pick<PptxParagraph, "listMarker" | "bulletColor" | "bulletFontSize" | "bulletImagePath">,
  markerX: number,
): Partial<
  Pick<PptxParagraph, "listMarker" | "bulletColor" | "bulletFontSize" | "bulletImagePath">
> & { markerX?: number } {
  if (!para.listMarker) return {};
  return {
    listMarker: para.listMarker,
    markerX,
    ...(para.bulletColor ? { bulletColor: para.bulletColor } : {}),
    ...(para.bulletFontSize !== undefined ? { bulletFontSize: para.bulletFontSize } : {}),
    ...(para.bulletImagePath ? { bulletImagePath: para.bulletImagePath } : {}),
  };
}
