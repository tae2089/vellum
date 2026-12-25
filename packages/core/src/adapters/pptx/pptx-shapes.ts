import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import { emuToPt } from "./pptx-helpers.js";
import { parsePptxParagraph } from "./pptx-text-parse.js";
import { type PptxThemeColors, resolveDrawingColor } from "./pptx-theme.js";
import type { PptxChart, PptxImage, PptxParagraph, PptxTable, PptxTextBox } from "./pptx-types.js";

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

export function stripPptxAlternateContent(xml: string): string {
  return xml.replace(
    /<mc:AlternateContent\b[^>]*>([\s\S]*?)<\/mc:AlternateContent>/g,
    (_full, inner: string) =>
      /<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/.exec(inner)?.[1] ??
      /<mc:Fallback\b[^>]*>([\s\S]*?)<\/mc:Fallback>/.exec(inner)?.[1] ??
      "",
  );
}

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

function extractSolidFillColor(xml: string, theme: PptxThemeColors): string | undefined {
  if (matchTagBlocks(xml, "a:noFill").length > 0) return undefined;
  const solid = matchTagBlocks(xml, "a:solidFill")[0];
  return solid ? (resolveDrawingColor(solid.body, theme) ?? undefined) : undefined;
}

function parseShapeFillStroke(
  spXml: string,
  theme: PptxThemeColors,
): { fillColor?: string; strokeColor?: string; strokeWidth?: number; shapeType?: string } {
  const spPr = matchTagBlocks(spXml, "p:spPr")[0]?.body ?? "";
  if (!spPr) return {};
  const shapeType = matchTagBlocks(spPr, "a:prstGeom")[0]
    ? (getXmlAttr(matchTagBlocks(spPr, "a:prstGeom")[0]?.header ?? "", "prst") ?? undefined)
    : undefined;
  const ln = matchTagBlocks(spPr, "a:ln")[0];
  const spPrBody = ln ? `${spPr.slice(0, ln.start)}${spPr.slice(ln.end)}` : spPr;
  const fillColor = extractSolidFillColor(spPrBody, theme);
  const strokeColor = ln ? extractSolidFillColor(ln.body, theme) : undefined;
  const lnW = ln ? emuToPt(getXmlAttr(ln.header, "w"), 0) : 0;
  return {
    ...(fillColor ? { fillColor } : {}),
    ...(strokeColor ? { strokeColor, strokeWidth: lnW > 0 ? Math.max(0.5, lnW) : 1 } : {}),
    ...(shapeType ? { shapeType } : {}),
  };
}

function parseShapeBox(
  spXml: string,
  theme: PptxThemeColors,
  slideNumber: number,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
  group?: GroupTransform | null,
): PptxTextBox | null {
  const box = resolveShapeBox(spXml, layoutBoxes, masterBoxes, group);
  const style = parseShapeFillStroke(spXml, theme);
  const txBody = matchTagBlocks(spXml, "p:txBody")[0];
  const paragraphs: PptxParagraph[] = [];
  const autoCounters = new Map<string, number>();
  if (txBody) {
    for (const p of matchTagBlocks(txBody.body, "a:p")) {
      const parsed = parsePptxParagraph(p.body, theme, slideNumber, autoCounters);
      if (parsed) paragraphs.push(parsed);
    }
  }
  if (paragraphs.length === 0 && !style.fillColor && !style.strokeColor) return null;
  return { ...box, paragraphs, ...style };
}

function parseCellText(tcBody: string): string {
  return matchTagBlocks(tcBody, "a:p")
    .map((p) =>
      matchBalancedTags(p.body, ["a:r", "a:br"])
        .map((n) =>
          n.tag === "a:br"
            ? "\n"
            : matchTagBlocks(n.body, "a:t")
                .map((t) => decodeXmlEntities(t.body))
                .join(""),
        )
        .join(""),
    )
    .join("\n");
}

function parseGraphicTable(frameXml: string, box: PptxBox): PptxTable | null {
  const tbl = matchTagBlocks(frameXml, "a:tbl")[0];
  if (!tbl) return null;
  const grid = matchTagBlocks(tbl.body, "a:tblGrid")[0];
  const colWidths = grid
    ? matchTagBlocks(grid.body, "a:gridCol").map((c) => emuToPt(getXmlAttr(c.header, "w"), 0))
    : [];
  const rows: string[][] = [];
  const rowHeights: number[] = [];
  for (const tr of matchTagBlocks(tbl.body, "a:tr")) {
    rowHeights.push(emuToPt(getXmlAttr(tr.header, "h"), 0));
    const cells = matchTagBlocks(tr.body, "a:tc").map((tc) => parseCellText(tc.body));
    if (cells.length > 0) rows.push(cells);
  }
  if (rows.length === 0) return null;
  return {
    ...box,
    rows,
    ...(colWidths.some((w) => w > 0) ? { colWidths } : {}),
    ...(rowHeights.some((h) => h > 0) ? { rowHeights } : {}),
  };
}

export interface WalkShapeContext {
  rels: Map<string, string>;
  chartMap: Map<string, OoxmlChart>;
  theme: PptxThemeColors;
  slideNumber: number;
  layoutBoxes?: PlaceholderBoxMap;
  masterBoxes?: PlaceholderBoxMap;
  skipPlaceholders?: boolean;
}

export interface SlideElements {
  textBoxes: PptxTextBox[];
  images: PptxImage[];
  tables: PptxTable[];
  charts: PptxChart[];
}

function walkGraphicFrame(
  body: string,
  ctx: WalkShapeContext,
  group: GroupTransform | null,
  out: SlideElements,
): void {
  const box = resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group);
  const tbl = parseGraphicTable(body, box);
  if (tbl) {
    out.tables.push(tbl);
    return;
  }
  const chartTag = /<c:chart\b[^>]*>/.exec(body);
  const rId = chartTag ? getXmlAttr(chartTag[0], "r:id") : null;
  const target = rId ? ctx.rels.get(rId)?.toLowerCase() : undefined;
  const chart = target ? ctx.chartMap.get(target) : undefined;
  if (chart) out.charts.push({ ...box, chart });
  else {
    out.textBoxes.push({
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
    });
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
    out.images.push({
      ...resolveShapeBox(body, ctx.layoutBoxes, ctx.masterBoxes, group),
      mediaPath,
    });
  }
}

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
    for (const child of matchBalancedTags(body, ["p:grpSp", "p:sp", "p:pic", "p:graphicFrame"])) {
      walkNode(child.tag, child.body, ctx, nextGroup, out);
    }
  } else if (tag === "p:sp") {
    if (ctx.skipPlaceholders && extractPlaceholderRef(body)) return;
    const tb = parseShapeBox(
      body,
      ctx.theme,
      ctx.slideNumber,
      ctx.layoutBoxes,
      ctx.masterBoxes,
      group,
    );
    if (tb) out.textBoxes.push(tb);
  } else if (tag === "p:pic") walkPicture(body, ctx, group, out);
  else if (tag === "p:graphicFrame") walkGraphicFrame(body, ctx, group, out);
}

/** Recursively extracts shapes, nested groups, pictures, tables, and charts from a slide `spTree`. */
export function walkShapeTree(xml: string, ctx: WalkShapeContext): SlideElements {
  const clean = stripPptxAlternateContent(xml);
  const spTree = matchTagBlocks(clean, "p:spTree")[0]?.body ?? clean;
  const out: SlideElements = { textBoxes: [], images: [], tables: [], charts: [] };
  for (const node of matchBalancedTags(spTree, ["p:grpSp", "p:sp", "p:pic", "p:graphicFrame"])) {
    walkNode(node.tag, node.body, ctx, null, out);
  }
  return out;
}
