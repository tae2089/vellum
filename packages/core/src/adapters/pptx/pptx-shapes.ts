import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import { assertOfficeXmlDepth } from "../office-limits.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  applyGroupMeta,
  composeGroupTransform,
  type GroupTransform,
  mapBoxThroughGroup,
  type PptxBox,
} from "./pptx-group.js";
import { emuToPt, parseGraphicTable } from "./pptx-helpers.js";
import { parseObjectLink } from "./pptx-links.js";
import { pictureEffects } from "./pptx-picture-effects.js";
import {
  consumeShapeBudget,
  createShapeLevelStyleResolver,
  type PptxParseStats,
  type PptxShapeBudget,
} from "./pptx-style-cache.js";
import {
  type GroupFillContext,
  isPptxNodeHidden,
  parseBlipOpacity,
  parsePptxConnector,
  parseShapeFillStroke,
  parseSrcRect,
  parseTransformMeta,
  resolveGroupFill,
  stripPptxAlternateContent,
} from "./pptx-style-refs.js";

export {
  composeGroupTransform,
  type GroupTransform,
  mapBoxThroughGroup,
  type PptxBox,
  stripPptxAlternateContent,
};

import { parsePptxParagraph } from "./pptx-text-parse.js";
import { type PptxTextStyleCascade, parseBodyPr } from "./pptx-text-styles.js";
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
export interface PlaceholderBoxMap {
  byIdx: Map<string, PptxBox>;
  byType: Map<string, PptxBox>;
}

const DEFAULT_BOX: PptxBox = { x: 40, y: 40, width: 640, height: 120 };
export function parseOptionalTransform(xml: string): PptxBox | null {
  const xfrm = matchTagBlocks(xml, "a:xfrm")[0] ?? matchTagBlocks(xml, "p:xfrm")[0];
  if (!xfrm) return null;
  const off = matchTagBlocks(xfrm.body, "a:off")[0];
  const ext = matchTagBlocks(xfrm.body, "a:ext")[0];
  if (!off && !ext) return null;
  // Preserve exact shape/connector dimensions including 0-height/width lines and thin dividers (#1025).
  return {
    x: emuToPt(off ? getXmlAttr(off.header, "x") : null, 0),
    y: emuToPt(off ? getXmlAttr(off.header, "y") : null, 0),
    width: Math.max(0, emuToPt(ext ? getXmlAttr(ext.header, "cx") : null, 640)),
    height: Math.max(0, emuToPt(ext ? getXmlAttr(ext.header, "cy") : null, 80)),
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
  groupFill?: GroupFillContext | null,
): PptxTextBox | null {
  const box = resolveShapeBox(spXml, ctx.layoutBoxes, ctx.masterBoxes, group);
  const { fontRefColor, ...style } = parseShapeFillStroke(spXml, ctx.theme, ctx.rels, groupFill);
  const meta = applyGroupMeta(
    parseTransformMeta(matchTagBlocks(spXml, "p:spPr")[0]?.body ?? spXml),
    group,
  );
  const phRef = extractPlaceholderRef(spXml);
  const txBody = matchTagBlocks(spXml, "p:txBody")[0];
  const shapeLstStyleXml = txBody ? (matchTagBlocks(txBody.body, "a:lstStyle")[0]?.body ?? "") : "";
  const layoutPh = lookupLayoutPlaceholderStyle(ctx.styleCascade, phRef);
  const ownBodyPr = txBody ? parseBodyPr(txBody.body) : {};
  const autoCounters = new Map<string, number>();
  const autoTypes = new Map<string, string>();
  const fontScale = ownBodyPr.fontScale ?? 1;
  const getStyle = createShapeLevelStyleResolver(
    ctx.styleCascade,
    phRef,
    fontRefColor,
    shapeLstStyleXml,
    ctx.theme,
    ctx.parseStats,
  );
  const paragraphs = txBody
    ? matchTagBlocks(txBody.body, "a:p")
        .map((p) =>
          parsePptxParagraph(
            p.body,
            ctx.theme,
            ctx.slideNumber,
            autoCounters,
            getStyle,
            fontScale,
            autoTypes,
            ctx.rels,
          ),
        )
        .filter((p): p is PptxParagraph => p !== null)
    : [];
  const link = parseObjectLink(spXml, ctx.rels);
  const hasVisibleText = paragraphs.some((p) => p.text.trim().length > 0);
  if (
    !hasVisibleText &&
    !link.hyperlink &&
    !link.destSlidePath &&
    !style.fillColor &&
    !style.fillGradient &&
    !style.fillPattern &&
    !style.strokeColor &&
    !style.fillImagePath &&
    !style.customGeom
  ) {
    return null;
  }
  return {
    ...box,
    ...link,
    paragraphs: hasVisibleText ? paragraphs : [],
    ...style,
    ...meta,
    ...pickBoxLayoutMeta(ownBodyPr, layoutPh, phRef),
  };
}

function pickBoxLayoutMeta(
  ownBodyPr: ReturnType<typeof parseBodyPr>,
  layoutPh: ReturnType<typeof lookupLayoutPlaceholderStyle>,
  phRef: { type: string | null; idx: string | null } | null,
) {
  const anchor = ownBodyPr.anchor ?? layoutPh?.anchor;
  const insets = ownBodyPr.insets ?? layoutPh?.insets;
  const isTitle = phRef?.type === "title" || phRef?.type === "ctrTitle";
  return {
    ...(anchor ? { anchor } : {}),
    ...(insets ? { insets } : {}),
    ...(ownBodyPr.noWrap ? { noWrap: true } : {}),
    ...(ownBodyPr.vert ? { vert: ownBodyPr.vert } : {}),
    bodyText: ownBodyPr.bodyText ?? layoutPh?.bodyText,
    ...(ownBodyPr.numCol ? { numCol: ownBodyPr.numCol } : {}),
    ...(ownBodyPr.fontScale !== undefined ? { fontScale: ownBodyPr.fontScale } : {}),
    ...(isTitle ? { isTitle: true } : {}),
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
  shapeBudget?: PptxShapeBudget;
  parseStats?: PptxParseStats;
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
  const tbl = parseGraphicTable(body, box, ctx.theme, ctx.rels);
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
    return;
  }
  const fallbackBlip = matchTagBlocks(body, "a:blip")[0];
  const fallbackRid = fallbackBlip ? getXmlAttr(fallbackBlip.header, "r:embed") : null;
  const fallbackMedia = fallbackRid ? ctx.rels.get(fallbackRid) : undefined;
  if (fallbackMedia) {
    const img: PptxImage = { ...box, mediaPath: fallbackMedia };
    out.images.push(img);
    out.elements.push({ kind: "image", item: img });
    return;
  }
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

function walkPicture(
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  out: SlideElements,
): void {
  const blip = matchTagBlocks(body, "a:blip")[0];
  const rId = blip ? getXmlAttr(blip.header, "r:embed") : null;
  const mediaPath = rId ? ctx.rels.get(rId) : undefined;
  if (!mediaPath) return;
  const meta = applyGroupMeta(
    parseTransformMeta(matchTagBlocks(body, "p:spPr")[0]?.body ?? body),
    group,
  );
  const srcRect = parseSrcRect(body);
  const st = parseShapeFillStroke(body, ctx.theme, ctx.rels);
  const opacity = parseBlipOpacity(body);
  const img: PptxImage = {
    ...resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group),
    mediaPath,
    ...parseObjectLink(body, ctx.rels),
    ...meta,
    ...(srcRect ? { srcRect } : {}),
    ...(st.shapeType ? { shapeType: st.shapeType } : {}),
    ...(st.adjustments ? { adjustments: st.adjustments } : {}),
    ...(st.strokeColor ? { strokeColor: st.strokeColor, strokeWidth: st.strokeWidth ?? 1 } : {}),
    ...(st.dashStyle ? { dashStyle: st.dashStyle } : {}),
    ...(st.strokeGradient ? { strokeGradient: st.strokeGradient } : {}),
    ...(st.doubleStroke ? { doubleStroke: true } : {}),
    ...pictureEffects(blip?.body, ctx.theme),
    ...(opacity !== undefined ? { opacity } : {}),
  };
  out.images.push(img);
  out.elements.push({ kind: "image", item: img });
}

const TREE_TAGS = ["p:grpSp", "p:sp", "p:cxnSp", "p:pic", "p:graphicFrame"] as const;
const GRP_SCAN_TAGS = ["p:grpSpPr", ...TREE_TAGS] as const;

function walkNode(
  tag: string,
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  groupFill: GroupFillContext | null,
  out: SlideElements,
  depth: number,
): void {
  assertOfficeXmlDepth(depth);
  if (isPptxNodeHidden(body)) return;
  if (tag === "p:sp" && ctx.skipPlaceholders && extractPlaceholderRef(body)) return;
  consumeShapeBudget(ctx.shapeBudget, 1);
  if (tag === "p:grpSp") {
    const grpNodes = matchBalancedTags(body, GRP_SCAN_TAGS);
    const grpSpPr = grpNodes.find((n) => n.tag === "p:grpSpPr")?.body ?? "";
    const nextGroup = composeGroupTransform(group, grpSpPr);
    const nextFill = resolveGroupFill(grpSpPr, ctx.theme, ctx.rels, groupFill);
    for (const child of grpNodes) {
      if (child.tag !== "p:grpSpPr") {
        walkNode(child.tag, child.body, ctx, nextGroup, nextFill, out, depth + 1);
      }
    }
  } else if (tag === "p:sp") {
    const tb = parseShapeBox(body, ctx, group, groupFill);
    if (tb) {
      out.textBoxes.push(tb);
      out.elements.push({ kind: "textBox", item: tb });
    }
  } else if (tag === "p:cxnSp") {
    const rawConn = parsePptxConnector(
      body,
      resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group),
      ctx.theme,
    );
    const conn: PptxConnector = { ...rawConn, ...applyGroupMeta(rawConn, group) };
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
    walkNode(node.tag, node.body, ctx, null, null, out, 1);
  }
  return out;
}
