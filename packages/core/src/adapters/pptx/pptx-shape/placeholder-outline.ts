import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { emuToPt } from "../pptx-helpers.js";
import type { PptxThemeColors } from "../pptx-theme.js";
import type { PptxTextBox } from "../pptx-types.js";
import { parseDashStyle } from "./line-dash.js";
import { type PptxShadow, parseOuterShadow } from "./shape-shadow.js";

export type PlaceholderOutline = Pick<
  PptxTextBox,
  "strokeColor" | "strokeGradient" | "strokeWidth" | "doubleStroke" | "strokeGeometry" | "dashStyle"
>;

export function mergePlaceholderOutline(
  xml: string,
  own: PlaceholderOutline,
  ancestor: PlaceholderOutline = {},
): PlaceholderOutline {
  const properties = matchTagBlocks(xml, "p:spPr")[0]?.body ?? "";
  const style = matchTagBlocks(xml, "p:style")[0]?.body ?? "";
  // A line style reference replaces the outline template; explicit properties have already been
  // applied over its matrix entry by parseShapeFillStroke.
  if (matchTagBlocks(style, "a:lnRef").length) return own;
  const line = matchTagBlocks(properties, "a:ln")[0];
  if (!line) return ancestor;
  if (matchTagBlocks(line.body, "a:noFill").length) return {};
  const result = { ...ancestor };
  mergeLineInk(result, own);
  const width = emuToPt(getXmlAttr(line.header, "w"), 0);
  if (width > 0) result.strokeWidth = Math.max(0.5, width);
  else if (result.strokeWidth === undefined && own.strokeWidth !== undefined)
    result.strokeWidth = own.strokeWidth;
  const dash = parseDashStyle(line.body, true);
  if (dash === "solid") delete result.dashStyle;
  else if (dash) result.dashStyle = dash;
  const compound = getXmlAttr(line.header, "cmpd");
  if (compound === "dbl") result.doubleStroke = true;
  else if (compound) delete result.doubleStroke;
  if (own.strokeGeometry)
    result.strokeGeometry = { ...ancestor.strokeGeometry, ...own.strokeGeometry };
  return result;
}

function mergeLineInk(result: PlaceholderOutline, own: PlaceholderOutline): void {
  if (!own.strokeColor) return;
  result.strokeColor = own.strokeColor;
  if (own.strokeGradient) result.strokeGradient = own.strokeGradient;
  else delete result.strokeGradient;
}

export function inheritPlaceholderShadow(
  xml: string,
  theme: PptxThemeColors,
  own?: PptxShadow,
  ancestor?: PptxShadow,
): PptxShadow | undefined {
  const properties = matchTagBlocks(xml, "p:spPr")[0]?.body ?? "";
  const effects =
    matchTagBlocks(properties, "a:effectLst")[0] ?? matchTagBlocks(properties, "a:effectDag")[0];
  if (effects) return parseOuterShadow(effects.body, theme);
  const style = matchTagBlocks(xml, "p:style")[0]?.body ?? "";
  return matchTagBlocks(style, "a:effectRef").length ? own : ancestor;
}
