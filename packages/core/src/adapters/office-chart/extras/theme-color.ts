import { extractSolidFillHex } from "../../office-chart-format.js";
import { matchBalancedTags } from "../../office-xml-balance.js";
import { resolveDrawingColor } from "../../pptx/pptx-theme.js";

/** A written color, or the theme reference to resolve in the owning slide or workbook. */
export interface ExtraColor {
  color?: string;
  themeXml?: string;
}

export function readExtraColor(xml: string | undefined): ExtraColor {
  const color = extractSolidFillHex(xml);
  if (color) return { color };
  const scheme = matchBalancedTags(xml ?? "", ["a:schemeClr"])[0];
  return scheme ? { themeXml: scheme.full } : {};
}

export function themedColor(
  value: ExtraColor | undefined,
  theme: ReadonlyMap<string, string>,
): ExtraColor | undefined {
  if (!value?.themeXml) return value;
  const color = resolveDrawingColor(value.themeXml, theme as Map<string, string>);
  return color ? { ...value, color } : value;
}
