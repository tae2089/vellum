import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import {
  type PptxThemeColors,
  parseBlipFillImagePath,
  parseGradientFill,
  parsePatternFill,
  resolveDrawingColor,
} from "../pptx-theme.js";
import type { PptxGradientFill, SlideBackgroundFill } from "../pptx-types.js";
import { type PictureTile, parseBlipFillTile } from "./picture-tile.js";
import {
  readThemeStyle,
  readThemeStyleRelationships,
  themeWithPlaceholder,
} from "./theme-style-matrix.js";

export interface PptxBackgroundStyle {
  color?: string;
  gradient?: PptxGradientFill;
  imagePath?: string;
  imageTile?: PictureTile;
}

export function shapeSlideBackgroundFill(
  slideXml: string,
  getSize: () => Pick<SlideBackgroundFill, "width" | "height">,
  style: PptxBackgroundStyle | null,
): SlideBackgroundFill | undefined {
  if (!/<p:sp\s[^>]*\buseBgFill\s*=\s*["'](?:1|true)["']/.test(slideXml)) return;
  return { ...getSize(), ...style, color: style?.color ?? "#ffffff" };
}

function backgroundFill(
  xml: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): PptxBackgroundStyle | null {
  if (matchTagBlocks(xml, "a:noFill").length > 0) return null;
  const imagePath = parseBlipFillImagePath(xml, rels);
  if (imagePath) return { imagePath, imageTile: parseBlipFillTile(xml) };
  const solid = matchTagBlocks(xml, "a:solidFill")[0];
  if (solid) {
    const color = resolveDrawingColor(solid.body, theme);
    return color ? { color } : null;
  }
  const gradient = parseGradientFill(xml, theme);
  if (gradient) return { color: gradient.stops[0]?.color, gradient };
  const pattern = parsePatternFill(xml, theme);
  return pattern ? { color: pattern.blendedColor } : null;
}

/** Resolves a direct slide background or the theme format entry selected by bgRef. */
export function parseSlideBackgroundRich(
  xml: string,
  theme: PptxThemeColors,
  rels?: ReadonlyMap<string, string>,
): PptxBackgroundStyle | null {
  const bg = matchTagBlocks(xml, "p:bg")[0];
  if (!bg) return null;
  const props = matchTagBlocks(bg.body, "p:bgPr")[0];
  if (props) return backgroundFill(props.body, theme, rels);
  const ref = matchTagBlocks(bg.body, "p:bgRef")[0];
  if (!ref) return null;
  const color = resolveDrawingColor(ref.body, theme);
  const idx = Number(getXmlAttr(ref.header, "idx"));
  const style = readThemeStyle(theme, idx >= 1001 ? "background" : "fill", idx);
  const resolved = style
    ? backgroundFill(style, themeWithPlaceholder(theme, color), readThemeStyleRelationships(theme))
    : null;
  return resolved ?? (color ? { color } : null);
}

/** Extracts slide/layout/master background color, returning null when absent so callers can cascade. */
export function parseSlideBackground(xml: string, theme: PptxThemeColors): string | null {
  return parseSlideBackgroundRich(xml, theme)?.color ?? null;
}
