import { matchTagBlocks } from "../../docx/docx-xml.js";
import { findDirectXmlChildren } from "../pptx-font-utils.js";
import { type GroupFillContext, parseShapeFillStroke } from "../pptx-style-refs.js";
import type { PptxThemeColors } from "../pptx-theme.js";
import {
  extractPlaceholderRef,
  lookupPlaceholder,
  type PlaceholderBoxMap,
} from "./box-transform.js";
import {
  inheritPlaceholderShadow,
  mergePlaceholderOutline,
  type PlaceholderOutline,
} from "./placeholder-outline.js";
import type { PptxShadow } from "./shape-shadow.js";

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
    xml,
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

function cascadeDecoration(
  theme: PptxThemeColors,
  paints: (ReturnType<typeof collectPaint> | undefined)[],
) {
  let outline: PlaceholderOutline = {};
  let shadow: PptxShadow | undefined;
  for (const paint of paints) {
    if (!paint) continue;
    outline = mergePlaceholderOutline(paint.xml, paint.outline, outline);
    shadow = inheritPlaceholderShadow(paint.xml, theme, paint.shadow, shadow);
  }
  return { ...outline, ...(shadow ? { shadow } : {}) };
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
  const geometry = direct.present.geom
    ? direct.geometry
    : layout?.present.geom
      ? layout.geometry
      : master?.geometry;
  return {
    ...fill,
    ...cascadeDecoration(theme, [master, layout, direct]),
    ...geometry,
    ...(direct.fontRefColor ? { fontRefColor: direct.fontRefColor } : {}),
  };
}
