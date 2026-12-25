import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { emuToPt, parseGraphicTable } from "./pptx-helpers.js";
import {
  extractSolidFillColor,
  parsePptxConnector,
  parsePStyleRefs,
  parseTransformMeta,
  stripPptxAlternateContent,
} from "./pptx-style-refs.js";

export { stripPptxAlternateContent };

import { parsePptxParagraph } from "./pptx-text-parse.js";
import {
  type PptxTextStyleCascade,
  parseBodyPr,
  resolveInheritedLevelStyle,
} from "./pptx-text-styles.js";
import type { PptxThemeColors } from "./pptx-theme.js";
import type {
  PptxChart,
  PptxConnector,
  PptxImage,
  PptxLayerElement,
  PptxParagraph,
  PptxTable,
  PptxTextBox,
} from "./pptx-types.js";

export interface PptxBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GroupTransform {
  offX: number;
  offY: number;
  chOffX: number;
  chOffY: number;
  scaleX: number;
  scaleY: number;
}

export interface PlaceholderBoxMap {
  byIdx: Map<string, PptxBox>;
  byType: Map<string, PptxBox>;
}

const DEFAULT_BOX: PptxBox = { x: 40, y: 40, width: 640, height: 120 };

export function mapBoxThroughGroup(box: PptxBox, g: GroupTransform | null): PptxBox {
  if (!g) return box;
  return {
    x: g.offX + (box.x - g.chOffX) * g.scaleX,
    y: g.offY + (box.y - g.chOffY) * g.scaleY,
    width: Math.max(1, box.width * g.scaleX),
    height: Math.max(1, box.height * g.scaleY),
  };
}

function parseGroupTransform(grpSpPrXml: string): GroupTransform | null {
  const xfrm = matchTagBlocks(grpSpPrXml, "a:xfrm")[0];
  if (!xfrm) return null;
  const off = matchTagBlocks(xfrm.body, "a:off")[0];
  const ext = matchTagBlocks(xfrm.body, "a:ext")[0];
  const chOff = matchTagBlocks(xfrm.body, "a:chOff")[0];
  const chExt = matchTagBlocks(xfrm.body, "a:chExt")[0];
  const offX = emuToPt(off ? getXmlAttr(off.header, "x") : null, 0);
  const offY = emuToPt(off ? getXmlAttr(off.header, "y") : null, 0);
  const extW = emuToPt(ext ? getXmlAttr(ext.header, "cx") : null, 0);
  const extH = emuToPt(ext ? getXmlAttr(ext.header, "cy") : null, 0);
  const chOffX = emuToPt(chOff ? getXmlAttr(chOff.header, "x") : null, offX);
  const chOffY = emuToPt(chOff ? getXmlAttr(chOff.header, "y") : null, offY);
  const chExtW = emuToPt(chExt ? getXmlAttr(chExt.header, "cx") : null, extW);
  const chExtH = emuToPt(chExt ? getXmlAttr(chExt.header, "cy") : null, extH);
  return {
    offX,
    offY,
    chOffX,
    chOffY,
    scaleX: chExtW > 0 && extW > 0 ? extW / chExtW : 1,
    scaleY: chExtH > 0 && extH > 0 ? extH / chExtH : 1,
  };
}

export function composeGroupTransform(
  parent: GroupTransform | null,
  grpSpPrXml: string,
): GroupTransform | null {
  const local = parseGroupTransform(grpSpPrXml);
  if (!local) return parent;
  if (!parent) return local;
  const mappedOrigin = mapBoxThroughGroup(
    { x: local.offX, y: local.offY, width: 1, height: 1 },
    parent,
  );
  return {
    offX: mappedOrigin.x,
    offY: mappedOrigin.y,
    chOffX: local.chOffX,
    chOffY: local.chOffY,
    scaleX: parent.scaleX * local.scaleX,
    scaleY: parent.scaleY * local.scaleY,
  };
}

export function parseOptionalTransform(xml: string): PptxBox | null {
  const xfrm = matchTagBlocks(xml, "a:xfrm")[0] ?? matchTagBlocks(xml, "p:xfrm")[0];
  if (!xfrm) return null;
  const off = matchTagBlocks(xfrm.body, "a:off")[0];
  const ext = matchTagBlocks(xfrm.body, "a:ext")[0];
  if (!off && !ext) return null;
  return {
    x: emuToPt(off ? getXmlAttr(off.header, "x") : null, 0),
    y: emuToPt(off ? getXmlAttr(off.header, "y") : null, 0),
    width: Math.max(20, emuToPt(ext ? getXmlAttr(ext.header, "cx") : null, 640)),
    height: Math.max(16, emuToPt(ext ? getXmlAttr(ext.header, "cy") : null, 80)),
  };
}

export function extractPlaceholderRef(
  xml: string,
): { type: string | null; idx: string | null } | null {
  const ph = matchTagBlocks(xml, "p:ph")[0];
  if (!ph) return null;
  const type = getXmlAttr(ph.header, "type");
  const idx = getXmlAttr(ph.header, "idx");
  return { type: type ?? (idx ? null : "body"), idx };
}

export function collectPlaceholderBoxes(xml: string): PlaceholderBoxMap {
  const byIdx = new Map<string, PptxBox>();
  const byType = new Map<string, PptxBox>();
  for (const sp of matchTagBlocks(xml, "p:sp")) {
    const ref = extractPlaceholderRef(sp.body);
    const box = parseOptionalTransform(sp.body);
    if (!ref || !box) continue;
    if (ref.idx && !byIdx.has(ref.idx)) byIdx.set(ref.idx, box);
    if (ref.type && !byType.has(ref.type)) byType.set(ref.type, box);
  }
  return { byIdx, byType };
}

function lookupPlaceholderBox(
  ref: { type: string | null; idx: string | null },
  map: PlaceholderBoxMap | undefined,
): PptxBox | null {
  if (!map) return null;
  if (ref.idx) {
    const hit = map.byIdx.get(ref.idx);
    if (hit) return hit;
  }
  if (ref.type) {
    const hit = map.byType.get(ref.type);
    if (hit) return hit;
    if (ref.type === "ctrTitle") return map.byType.get("title") ?? null;
    if (ref.type === "subTitle") return map.byType.get("body") ?? null;
  }
  return null;
}

export function resolveShapeBox(
  xml: string,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
  group?: GroupTransform | null,
): PptxBox {
  const explicit = parseOptionalTransform(xml);
  if (explicit) return mapBoxThroughGroup(explicit, group ?? null);
  const ref = extractPlaceholderRef(xml);
  if (ref) {
    const inherited =
      lookupPlaceholderBox(ref, layoutBoxes) ?? lookupPlaceholderBox(ref, masterBoxes);
    if (inherited) return inherited;
  }
  return mapBoxThroughGroup({ ...DEFAULT_BOX }, group ?? null);
}

function parseShapeFillStroke(
  spXml: string,
  theme: PptxThemeColors,
): {
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  shapeType?: string;
  fontRefColor?: string;
} {
  const spPr = matchTagBlocks(spXml, "p:spPr")[0]?.body ?? "";
  const prstBlock = matchTagBlocks(spPr, "a:prstGeom")[0];
  const shapeType = prstBlock ? (getXmlAttr(prstBlock.header, "prst") ?? undefined) : undefined;
  const ln = matchTagBlocks(spPr, "a:ln")[0];
  const spPrBody = ln ? `${spPr.slice(0, ln.start)}${spPr.slice(ln.end)}` : spPr;
  const hasExplicitNoFill = matchTagBlocks(spPrBody, "a:noFill").length > 0;
  const hasExplicitLnNoFill = ln ? matchTagBlocks(ln.body, "a:noFill").length > 0 : false;
  const styleRefs = parsePStyleRefs(spXml, theme);
  const fillColor =
    extractSolidFillColor(spPrBody, theme) ?? (hasExplicitNoFill ? undefined : styleRefs.fillColor);
  const strokeColor =
    (ln ? extractSolidFillColor(ln.body, theme) : undefined) ??
    (hasExplicitLnNoFill ? undefined : styleRefs.strokeColor);
  const lnW = ln ? emuToPt(getXmlAttr(ln.header, "w"), 0) : 0;
  return {
    ...(fillColor ? { fillColor } : {}),
    ...(strokeColor ? { strokeColor, strokeWidth: lnW > 0 ? Math.max(0.5, lnW) : 1 } : {}),
    ...(shapeType ? { shapeType } : {}),
    ...(styleRefs.fontColor ? { fontRefColor: styleRefs.fontColor } : {}),
  };
}

function lookupLayoutPlaceholderStyle(
  cascade: PptxTextStyleCascade | undefined,
  phRef: { type: string | null; idx: string | null } | null,
) {
  if (!cascade || !phRef) return undefined;
  return (
    (phRef.idx ? cascade.layoutByIdx.get(phRef.idx) : undefined) ??
    (phRef.type ? cascade.layoutByType.get(phRef.type) : undefined)
  );
}

function parseShapeBox(
  spXml: string,
  ctx: WalkShapeContext,
  group?: GroupTransform | null,
): PptxTextBox | null {
  const box = resolveShapeBox(spXml, ctx.layoutBoxes, ctx.masterBoxes, group);
  const { fontRefColor, ...style } = parseShapeFillStroke(spXml, ctx.theme);
  const meta = parseTransformMeta(matchTagBlocks(spXml, "p:spPr")[0]?.body ?? spXml);
  const phRef = extractPlaceholderRef(spXml);
  const txBody = matchTagBlocks(spXml, "p:txBody")[0];
  const shapeLstStyleXml = txBody ? (matchTagBlocks(txBody.body, "a:lstStyle")[0]?.body ?? "") : "";
  const layoutPh = lookupLayoutPlaceholderStyle(ctx.styleCascade, phRef);
  const ownBodyPr = txBody ? parseBodyPr(txBody.body) : {};
  const anchor = ownBodyPr.anchor ?? layoutPh?.anchor;
  const insets = ownBodyPr.insets ?? layoutPh?.insets;
  const autoCounters = new Map<string, number>();
  const getStyle = (lvl: number) =>
    resolveInheritedLevelStyle(
      ctx.styleCascade,
      phRef,
      lvl,
      fontRefColor,
      shapeLstStyleXml,
      ctx.theme,
    );
  const paragraphs = txBody
    ? matchTagBlocks(txBody.body, "a:p")
        .map((p) => parsePptxParagraph(p.body, ctx.theme, ctx.slideNumber, autoCounters, getStyle))
        .filter((p): p is PptxParagraph => p !== null)
    : [];
  const hasVisibleText = paragraphs.some((p) => p.text.trim().length > 0);
  if (!hasVisibleText && !style.fillColor && !style.strokeColor) return null;
  return {
    ...box,
    paragraphs: hasVisibleText ? paragraphs : [],
    ...style,
    ...meta,
    ...(anchor ? { anchor } : {}),
    ...(insets ? { insets } : {}),
  };
}

export interface WalkShapeContext {
  rels: Map<string, string>;
  chartMap: Map<string, OoxmlChart>;
  theme: PptxThemeColors;
  slideNumber: number;
  layoutBoxes?: PlaceholderBoxMap;
  masterBoxes?: PlaceholderBoxMap;
  styleCascade?: PptxTextStyleCascade;
  skipPlaceholders?: boolean;
}

export interface SlideElements {
  textBoxes: PptxTextBox[];
  images: PptxImage[];
  tables: PptxTable[];
  charts: PptxChart[];
  connectors: PptxConnector[];
  elements: PptxLayerElement[];
}

function walkGraphicFrame(
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  out: SlideElements,
): void {
  const box = resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group);
  const tbl = parseGraphicTable(body, box, ctx.theme);
  if (tbl) {
    out.tables.push(tbl);
    out.elements.push({ kind: "table", item: tbl });
    return;
  }
  const chartTag = /<c:chart\b[^>]*>/.exec(body);
  const rId = chartTag ? getXmlAttr(chartTag[0], "r:id") : null;
  const target = rId ? ctx.rels.get(rId)?.toLowerCase() : undefined;
  const chart = target ? ctx.chartMap.get(target) : undefined;
  if (chart) {
    const chItem: PptxChart = { ...box, chart };
    out.charts.push(chItem);
    out.elements.push({ kind: "chart", item: chItem });
  } else {
    const tb: PptxTextBox = {
      ...box,
      paragraphs: [
        {
          text: "[Unsupported graphic element]",
          fontSize: 11,
          bold: false,
          color: "#64748b",
          align: "center",
        },
      ],
    };
    out.textBoxes.push(tb);
    out.elements.push({ kind: "textBox", item: tb });
  }
}

function walkPicture(
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  out: SlideElements,
): void {
  const blip = matchTagBlocks(body, "a:blip")[0];
  const rId = blip ? getXmlAttr(blip.header, "r:embed") : null;
  const mediaPath = rId ? ctx.rels.get(rId) : undefined;
  if (mediaPath) {
    const meta = parseTransformMeta(matchTagBlocks(body, "p:spPr")[0]?.body ?? body);
    const img: PptxImage = {
      ...resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group),
      mediaPath,
      ...meta,
    };
    out.images.push(img);
    out.elements.push({ kind: "image", item: img });
  }
}

const TREE_TAGS = ["p:grpSp", "p:sp", "p:cxnSp", "p:pic", "p:graphicFrame"] as const;

function walkNode(
  tag: string,
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  out: SlideElements,
): void {
  if (tag === "p:grpSp") {
    const grpSpPr = matchTagBlocks(body, "p:grpSpPr")[0]?.body ?? "";
    const nextGroup = composeGroupTransform(group, grpSpPr);
    for (const child of matchBalancedTags(body, TREE_TAGS)) {
      walkNode(child.tag, child.body, ctx, nextGroup, out);
    }
  } else if (tag === "p:sp") {
    if (ctx.skipPlaceholders && extractPlaceholderRef(body)) return;
    const tb = parseShapeBox(body, ctx, group);
    if (tb) {
      out.textBoxes.push(tb);
      out.elements.push({ kind: "textBox", item: tb });
    }
  } else if (tag === "p:cxnSp") {
    const box = resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group);
    const conn = parsePptxConnector(body, box, ctx.theme);
    out.connectors.push(conn);
    out.elements.push({ kind: "connector", item: conn });
  } else if (tag === "p:pic") walkPicture(body, ctx, group, out);
  else if (tag === "p:graphicFrame") walkGraphicFrame(body, ctx, group, out);
}

/** Recursively extracts shapes, connectors, nested groups, pictures, tables, and charts preserving z-order (#667, #668). */
export function walkShapeTree(xml: string, ctx: WalkShapeContext): SlideElements {
  const clean = stripPptxAlternateContent(xml);
  const spTree = matchTagBlocks(clean, "p:spTree")[0]?.body ?? clean;
  const out: SlideElements = {
    textBoxes: [],
    images: [],
    tables: [],
    charts: [],
    connectors: [],
    elements: [],
  };
  for (const node of matchBalancedTags(spTree, TREE_TAGS)) {
    walkNode(node.tag, node.body, ctx, null, out);
  }
  return out;
}
