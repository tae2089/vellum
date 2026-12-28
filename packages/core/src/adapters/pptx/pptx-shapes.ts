import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { resolveChartTheme } from "../office-chart/theme-fill.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import { assertOfficeXmlDepth } from "../office-limits.js";
import { type BalancedTagMatch, matchBalancedTags } from "../office-xml-balance.js";
import {
  applyGroupMeta,
  composeGroupTransform,
  type GroupTransform,
  mapBoxThroughGroup,
  type PptxBox,
} from "./pptx-group.js";
import { parseGraphicTable } from "./pptx-helpers.js";
import { parseObjectLink } from "./pptx-links.js";
import { pictureEffects } from "./pptx-picture-effects.js";
import {
  collectPlaceholderBoxes,
  extractPlaceholderRef,
  type PlaceholderBoxMap,
  parseOptionalTransform,
  resolveShapeBox,
} from "./pptx-shape/box-transform.js";
import type { PptxTableStyleCatalog } from "./pptx-shape/custom-table-style.js";
import { parsePictureFillRect } from "./pptx-shape/picture-paint.js";
import { pictureMediaPath } from "./pptx-shape/picture-relationship.js";
import { resolvePlaceholderPaint } from "./pptx-shape/placeholder-paint.js";
import {
  consumeShapeBudget,
  createShapeLevelStyleResolver,
  type PptxParseStats,
  type PptxShapeBudget,
} from "./pptx-style-cache.js";
import {
  type GroupFillContext,
  isLineShape,
  isPptxNodeHidden,
  lineShapeHasStroke,
  parseBlipOpacity,
  parsePptxConnector,
  parseShapeFillStroke,
  parseSrcRect,
  parseTransformMeta,
  resolveGroupFill,
  stripPptxAlternateContent,
} from "./pptx-style-refs.js";

export {
  collectPlaceholderBoxes,
  composeGroupTransform,
  extractPlaceholderRef,
  type GroupTransform,
  mapBoxThroughGroup,
  type PlaceholderBoxMap,
  type PptxBox,
  parseOptionalTransform,
  resolveShapeBox,
  stripPptxAlternateContent,
};

import { inheritInsets } from "./pptx-text/placeholder-styles.js";
import { parsePptxParagraph } from "./pptx-text-parse.js";
import { type PptxTextStyleCascade, parseBodyPr, parseXmlBool } from "./pptx-text-styles.js";
import type { PptxThemeColors } from "./pptx-theme.js";
import type {
  PptxChart,
  PptxConnector,
  PptxImage,
  PptxLayerElement,
  PptxParagraph,
  PptxTable,
  PptxTextBox,
  SlideBackgroundFill,
} from "./pptx-types.js";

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
  textOnly = false,
  useSlideBackground?: SlideBackgroundFill,
): PptxTextBox | null {
  const box = resolveShapeBox(spXml, ctx.layoutBoxes, ctx.masterBoxes, group);
  const { fontRefColor, ...paint } = resolvePlaceholderPaint(
    spXml,
    ctx.theme,
    ctx.rels,
    ctx,
    groupFill,
  );
  const style: typeof paint = textOnly ? {} : paint;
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
    !useSlideBackground &&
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
    ...(useSlideBackground ? { useSlideBackground } : {}),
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
  const { insets } = inheritInsets(ownBodyPr, layoutPh?.insets);
  const vert = ownBodyPr.vert ?? layoutPh?.vert;
  const isTitle = phRef?.type === "title" || phRef?.type === "ctrTitle";
  return {
    ...(anchor ? { anchor } : {}),
    ...(insets ? { insets } : {}),
    ...(ownBodyPr.noWrap ? { noWrap: true } : {}),
    ...(vert ? { vert } : {}),
    bodyText: ownBodyPr.bodyText ?? layoutPh?.bodyText,
    ...(ownBodyPr.numCol ? { numCol: ownBodyPr.numCol } : {}),
    ...(ownBodyPr.fontScale !== undefined ? { fontScale: ownBodyPr.fontScale } : {}),
    ...(isTitle ? { isTitle: true } : {}),
  };
}

export interface WalkShapeContext {
  rels: Map<string, string>;
  chartMap: Map<string, OoxmlChart>;
  tableStyles?: PptxTableStyleCatalog;
  theme: PptxThemeColors;
  slideNumber: number;
  layoutBoxes?: PlaceholderBoxMap;
  masterBoxes?: PlaceholderBoxMap;
  slideBackgroundFill?: SlideBackgroundFill;
  layoutRels?: ReadonlyMap<string, string>;
  masterRels?: ReadonlyMap<string, string>;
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
  const tbl = parseGraphicTable(body, box, ctx.theme, ctx.rels, ctx.tableStyles);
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
    const chItem: PptxChart = { ...box, chart: resolveChartTheme(chart, ctx.theme) };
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
  const mediaPath = pictureMediaPath(body, blip?.header, ctx.rels);
  if (!mediaPath) return;
  const meta = applyGroupMeta(
    parseTransformMeta(matchTagBlocks(body, "p:spPr")[0]?.body ?? body),
    group,
  );
  const srcRect = parseSrcRect(body);
  const fillRect = parsePictureFillRect(body);
  const st = parseShapeFillStroke(body, ctx.theme, ctx.rels);
  const opacity = parseBlipOpacity(body);
  const img: PptxImage = {
    ...resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group),
    mediaPath,
    ...parseObjectLink(body, ctx.rels),
    ...meta,
    ...(srcRect ? { srcRect } : {}),
    ...(fillRect ? { fillRect } : {}),
    ...(st.fillColor ? { fillColor: st.fillColor } : {}),
    ...(st.fillGradient ? { fillGradient: st.fillGradient } : {}),
    ...(st.fillPattern ? { fillPattern: st.fillPattern } : {}),
    ...(st.shapeType ? { shapeType: st.shapeType } : {}),
    ...(st.adjustments ? { adjustments: st.adjustments } : {}),
    ...(st.strokeColor ? { strokeColor: st.strokeColor, strokeWidth: st.strokeWidth ?? 1 } : {}),
    ...(st.dashStyle ? { dashStyle: st.dashStyle } : {}),
    ...(st.strokeGradient ? { strokeGradient: st.strokeGradient } : {}),
    ...(st.doubleStroke ? { doubleStroke: true } : {}),
    ...(st.strokeGeometry ? { strokeGeometry: st.strokeGeometry } : {}),
    ...pictureEffects(blip?.body, ctx.theme),
    ...(opacity !== undefined ? { opacity } : {}),
  };
  out.images.push(img);
  out.elements.push({ kind: "image", item: img });
}

function appendConnector(
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  out: SlideElements,
): void {
  const raw = parsePptxConnector(
    body,
    resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group),
    ctx.theme,
  );
  const item: PptxConnector = { ...raw, ...applyGroupMeta(raw, group) };
  out.connectors.push(item);
  out.elements.push({ kind: "connector", item });
}

function walkShape(
  body: string,
  attrs: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  groupFill: GroupFillContext | null,
  out: SlideElements,
) {
  const line = isLineShape(body);
  if (line && lineShapeHasStroke(body)) appendConnector(body, ctx, group, out);
  const background =
    !line && parseXmlBool(getXmlAttr(attrs, "useBgFill")) ? ctx.slideBackgroundFill : undefined;
  const tb = parseShapeBox(body, ctx, group, groupFill, line, background);
  if (tb) {
    out.textBoxes.push(tb);
    out.elements.push({ kind: "textBox", item: tb });
  }
}

const TREE_TAGS = ["p:grpSp", "p:sp", "p:cxnSp", "p:pic", "p:graphicFrame"] as const;
const GRP_SCAN_TAGS = ["p:grpSpPr", ...TREE_TAGS] as const;

function walkNode(
  { tag, body, attrs }: BalancedTagMatch,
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
    const frame = nextGroup
      ? {
          x: nextGroup.offX,
          y: nextGroup.offY,
          width: nextGroup.extW,
          height: nextGroup.extH,
          rot: nextGroup.rot,
          flipH: nextGroup.flipH,
          flipV: nextGroup.flipV,
        }
      : undefined;
    const nextFill = resolveGroupFill(grpSpPr, ctx.theme, ctx.rels, groupFill, frame);
    for (const child of grpNodes) {
      if (child.tag !== "p:grpSpPr") {
        walkNode(child, ctx, nextGroup, nextFill, out, depth + 1);
      }
    }
  } else if (tag === "p:sp") {
    walkShape(body, attrs, ctx, group, groupFill, out);
  } else if (tag === "p:cxnSp") {
    appendConnector(body, ctx, group, out);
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
    walkNode(node, ctx, null, null, out, 1);
  }
  return out;
}
