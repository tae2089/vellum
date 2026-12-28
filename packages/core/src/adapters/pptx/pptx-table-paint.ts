import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  type PptxThemeColors,
  parseBlipFillImagePath,
  parseGradientFill,
  resolveDrawingColor,
} from "./pptx-theme.js";
import type { PptxTableBorderSide, PptxTableBorders } from "./pptx-types.js";

export function parseTableBorder(
  tcPrBody: string,
  tag: string,
  palette: PptxThemeColors,
): PptxTableBorderSide | null | undefined {
  const ln = matchTagBlocks(tcPrBody, tag)[0];
  if (!ln) return undefined;
  if (matchTagBlocks(ln.body, "a:noFill").length > 0) return null;
  const solid = matchTagBlocks(ln.body, "a:solidFill")[0];
  const color = solid ? resolveDrawingColor(solid.body, palette) : null;
  const rawWidth = Number.parseFloat(getXmlAttr(ln.header, "w") ?? "0");
  const w = Number.isFinite(rawWidth) ? rawWidth / 12700 : 0;
  const dash = matchTagBlocks(ln.body, "a:prstDash")[0];
  const dashStyle = dash ? getXmlAttr(dash.header, "val") : null;
  if (!color && w <= 0 && !dashStyle) return undefined;
  return {
    ...(dashStyle ? { dashStyle } : {}),
    color: color ?? "#cbd5e1",
    width: w > 0 ? Math.max(0.5, w) : 0.75,
  };
}

const edges = {
  left: "a:lnL",
  right: "a:lnR",
  top: "a:lnT",
  bottom: "a:lnB",
  diagonalDown: "a:lnTlToBr",
  diagonalUp: "a:lnBlToTr",
} as const;
export function cellPaint(xml: string, theme: PptxThemeColors, rels?: ReadonlyMap<string, string>) {
  const borders: PptxTableBorders = {};
  for (const key of Object.keys(edges) as (keyof typeof edges)[]) {
    const side = parseTableBorder(xml, edges[key], theme);
    if (side !== undefined) borders[key] = side;
  }
  // Keep line colors and gradients out of the cell background.
  const fill = matchBalancedTags(xml, [
    ...Object.values(edges),
    "a:noFill",
    "a:solidFill",
    "a:gradFill",
    "a:blipFill",
  ]).find((n) => n.tag.endsWith("Fill"));
  const fillColor = fill?.tag === "a:solidFill" ? resolveDrawingColor(fill.body, theme) : null;
  const fillGradient = fill?.tag === "a:gradFill" ? parseGradientFill(fill.full, theme) : null;
  const fillImagePath =
    fill?.tag === "a:blipFill" ? parseBlipFillImagePath(fill.full, rels) : undefined;
  const first = borders.left ?? borders.right ?? borders.top ?? borders.bottom;
  return {
    ...(fill?.tag === "a:noFill" ? { noFill: true } : {}),
    ...(fillColor ? { fillColor } : {}),
    ...(fillGradient ? { fillGradient } : {}),
    ...(fillImagePath ? { fillImagePath } : {}),
    ...(first ? { borderColor: first.color, borderWidth: first.width } : {}),
    ...(Object.keys(borders).length ? { borders } : {}),
  };
}
