import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { type PptxThemeColors, resolveDrawingColor } from "../pptx-theme.js";
import { type PptxShadow, parseOuterShadow } from "./shape-shadow.js";
import { readThemeStyle, themeWithPlaceholder } from "./theme-style-matrix.js";

export interface ThemeShapeFormat {
  xml: string;
  theme: PptxThemeColors;
}
export interface PptxStyleRefs {
  fillColor?: string;
  strokeColor?: string;
  fontColor?: string;
  fillFormat?: ThemeShapeFormat;
  lineFormat?: ThemeShapeFormat;
  shadow?: PptxShadow;
}

type Kind = "fill" | "line" | "effect";
export function parseThemeFormatRef(
  style: string,
  tag: string,
  kind: Kind,
  theme: PptxThemeColors,
) {
  const node = matchTagBlocks(style, tag)[0];
  if (!node) return {};
  const idx = Number(getXmlAttr(node.header, "idx"));
  if (!Number.isInteger(idx) || idx <= 0) return {};
  const color = resolveDrawingColor(node.body, theme);
  const xml = readThemeStyle(theme, kind === "fill" && idx >= 1001 ? "background" : kind, idx);
  return { color, format: xml ? { xml, theme: themeWithPlaceholder(theme, color) } : undefined };
}

/** Resolves quick-style matrix entries and the caller's placeholder colors. */
export function parsePStyleRefs(spXml: string, theme: PptxThemeColors): PptxStyleRefs {
  const style = matchTagBlocks(spXml, "p:style")[0]?.body;
  if (!style) return {};
  const fill = parseThemeFormatRef(style, "a:fillRef", "fill", theme);
  const line = parseThemeFormatRef(style, "a:lnRef", "line", theme);
  const effect = parseThemeFormatRef(style, "a:effectRef", "effect", theme).format;
  const fontColor = resolveDrawingColor(matchTagBlocks(style, "a:fontRef")[0]?.body ?? "", theme);
  const shadow = effect ? parseOuterShadow(effect.xml, effect.theme) : undefined;
  return {
    ...(fill.color ? { fillColor: fill.color } : {}),
    ...(line.color ? { strokeColor: line.color } : {}),
    ...(fontColor ? { fontColor } : {}),
    ...(fill.format ? { fillFormat: fill.format } : {}),
    ...(line.format ? { lineFormat: line.format } : {}),
    ...(shadow ? { shadow } : {}),
  };
}
