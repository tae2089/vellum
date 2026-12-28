import { matchTagBlocks } from "../../docx/docx-xml.js";
import { findDirectXmlChildren } from "../pptx-font-utils.js";
import { type GroupFillContext, parseShapeFillStroke } from "../pptx-style-refs.js";
import type { PptxThemeColors } from "../pptx-theme.js";
import {
  extractPlaceholderRef,
  lookupPlaceholder,
  type PlaceholderBoxMap,
} from "./box-transform.js";

const fillTags = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];
const geometryTags = ["a:prstGeom", "a:custGeom"];

type Rels = ReadonlyMap<string, string>;
interface Ancestors {
  layoutBoxes?: PlaceholderBoxMap;
  masterBoxes?: PlaceholderBoxMap;
  layoutRels?: Rels;
  masterRels?: Rels;
}

function paintGroups(xml: string) {
  const properties = matchTagBlocks(xml, "p:spPr")[0]?.body ?? "";
  const style = matchTagBlocks(xml, "p:style")[0]?.body ?? "";
  const nodes = findDirectXmlChildren(properties + style);
  return {
    fill: nodes.some((n) => fillTags.includes(n.tag) || n.tag === "a:fillRef"),
    line: nodes.some((n) => n.tag === "a:ln" || n.tag === "a:lnRef"),
    geom: nodes.some((n) => geometryTags.includes(n.tag)),
  };
}

function collectPaint(
  xml: string,
  theme: PptxThemeColors,
  rels: Rels | undefined,
  group?: GroupFillContext | null,
) {
  const {
    fillColor,
    fillGradient,
    fillPattern,
    fillImagePath,
    fillImageTile,
    shapeType,
    adjustments,
    customGeom,
    shadow,
    fontRefColor,
    ...outline
  } = parseShapeFillStroke(xml, theme, rels, group);
  const fill: GroupFillContext = {};
  if (fillColor) fill.fillColor = fillColor;
  if (fillGradient) fill.fillGradient = fillGradient;
  if (fillPattern) fill.fillPattern = fillPattern;
  if (fillImagePath) fill.fillImagePath = fillImagePath;
  if (fillImageTile) fill.fillImageTile = fillImageTile;
  return {
    present: paintGroups(xml),
    fill,
    outline,
    shadow,
    fontRefColor,
    geometry: {
      ...(shapeType ? { shapeType } : {}),
      ...(adjustments ? { adjustments } : {}),
      ...(customGeom ? { customGeom } : {}),
    },
  };
}

export function resolvePlaceholderPaint(
  xml: string,
  theme: PptxThemeColors,
  rels: Rels,
  ancestors: Ancestors,
  group?: GroupFillContext | null,
) {
  const ref = extractPlaceholderRef(xml);
  if (!ref) return parseShapeFillStroke(xml, theme, rels, group);
  const layoutXml = lookupPlaceholder(ref, ancestors.layoutBoxes?.paint);
  const layoutRef = layoutXml ? extractPlaceholderRef(layoutXml) : null;
  const masterXml = lookupPlaceholder(
    { idx: ref.idx, type: ref.type ?? layoutRef?.type ?? null },
    ancestors.masterBoxes?.paint,
  );
  if (!layoutXml && !masterXml) return parseShapeFillStroke(xml, theme, rels, group);
  const direct = collectPaint(xml, theme, rels, group);
  const layout = layoutXml ? collectPaint(layoutXml, theme, ancestors.layoutRels) : undefined;
  const master = masterXml ? collectPaint(masterXml, theme, ancestors.masterRels) : undefined;
  const fill = direct.present.fill
    ? direct.fill
    : layout?.present.fill
      ? layout.fill
      : master?.fill;
  const outline = direct.present.line
    ? direct.outline
    : layout?.present.line
      ? layout.outline
      : master?.outline;
  const geometry = direct.present.geom
    ? direct.geometry
    : layout?.present.geom
      ? layout.geometry
      : master?.geometry;
  return {
    ...fill,
    ...outline,
    ...geometry,
    ...(direct.shadow ? { shadow: direct.shadow } : {}),
    ...(direct.fontRefColor ? { fontRefColor: direct.fontRefColor } : {}),
  };
}
