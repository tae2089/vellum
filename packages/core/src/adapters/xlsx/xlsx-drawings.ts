import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { normalizeArgb } from "./xlsx-colors.js";
import type { XlsxSheetImage, XlsxSheetShape } from "./xlsx-types.js";

const EMU_PER_PX = 9525;
const DEFAULT_COL_PX = 104;
const DEFAULT_ROW_PX = 26;

export interface ParsedAnchorGeometry {
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
  fromColOffPx?: number;
  fromRowOffPx?: number;
  toColOffPx?: number;
  toRowOffPx?: number;
  widthPx?: number;
  heightPx?: number;
  absX?: number;
  absY?: number;
}

function firstTag(xml: string, names: readonly string[]) {
  for (const name of names) {
    const hit = matchTagBlocks(xml, name)[0];
    if (hit) return hit;
  }
  return undefined;
}

function readOffPx(xml: string, names: readonly string[]): number {
  const tag = firstTag(xml, names);
  const raw = tag ? Number.parseFloat(tag.body.trim()) : 0;
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw / EMU_PER_PX) : 0;
}

function readCoordWithOff(
  xml: string,
  tagNames: readonly string[],
): { col: number; row: number; colOffPx: number; rowOffPx: number } | null {
  const block = firstTag(xml, tagNames);
  if (!block) return null;
  const colRaw = firstTag(block.body, ["xdr:col", "col"])?.body ?? "0";
  const rowRaw = firstTag(block.body, ["xdr:row", "row"])?.body ?? "0";
  return {
    col: Math.max(0, Number.parseInt(colRaw.trim(), 10) || 0),
    row: Math.max(0, Number.parseInt(rowRaw.trim(), 10) || 0),
    colOffPx: readOffPx(block.body, ["xdr:colOff", "colOff"]),
    rowOffPx: readOffPx(block.body, ["xdr:rowOff", "rowOff"]),
  };
}

function readExtPx(xml: string): { widthPx: number; heightPx: number } | null {
  const ext = firstTag(xml, ["xdr:ext", "ext", "a:ext"]);
  if (!ext) return null;
  const cx = Number.parseFloat(getXmlAttr(ext.header, "cx") ?? "0");
  const cy = Number.parseFloat(getXmlAttr(ext.header, "cy") ?? "0");
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return null;
  return {
    widthPx: Math.max(8, Math.round(cx / EMU_PER_PX)),
    heightPx: Math.max(8, Math.round(cy / EMU_PER_PX)),
  };
}

function parseAbsoluteAnchor(anchorBody: string): ParsedAnchorGeometry {
  const pos = firstTag(anchorBody, ["xdr:pos", "pos"]);
  const absX = pos
    ? Math.round((Number.parseFloat(getXmlAttr(pos.header, "x") ?? "0") || 0) / EMU_PER_PX)
    : 0;
  const absY = pos
    ? Math.round((Number.parseFloat(getXmlAttr(pos.header, "y") ?? "0") || 0) / EMU_PER_PX)
    : 0;
  const ext = readExtPx(anchorBody) ?? { widthPx: 120, heightPx: 80 };
  return {
    fromCol: 0,
    fromRow: 0,
    toCol: Math.max(0, Math.ceil((absX + ext.widthPx) / DEFAULT_COL_PX) - 1),
    toRow: Math.max(0, Math.ceil((absY + ext.heightPx) / DEFAULT_ROW_PX) - 1),
    absX,
    absY,
    widthPx: ext.widthPx,
    heightPx: ext.heightPx,
  };
}

/** Reads geometry for `twoCellAnchor`, `oneCellAnchor`, or `absoluteAnchor` including EMU offsets (#1461, #1692). */
export function parseAnchorGeometry(anchorBody: string, isAbsolute: boolean): ParsedAnchorGeometry {
  if (isAbsolute) return parseAbsoluteAnchor(anchorBody);
  const from = readCoordWithOff(anchorBody, ["xdr:from", "from"]) ?? {
    col: 0,
    row: 0,
    colOffPx: 0,
    rowOffPx: 0,
  };
  const explicitTo = readCoordWithOff(anchorBody, ["xdr:to", "to"]);
  const ext = readExtPx(anchorBody);
  const toCol = explicitTo
    ? Math.max(from.col, explicitTo.col)
    : from.col +
      Math.max(0, Math.ceil(((ext?.widthPx ?? 160) + from.colOffPx) / DEFAULT_COL_PX) - 1);
  const toRow = explicitTo
    ? Math.max(from.row, explicitTo.row)
    : from.row +
      Math.max(0, Math.ceil(((ext?.heightPx ?? 120) + from.rowOffPx) / DEFAULT_ROW_PX) - 1);
  return {
    fromCol: from.col,
    fromRow: from.row,
    toCol,
    toRow,
    ...(from.colOffPx > 0 ? { fromColOffPx: from.colOffPx } : {}),
    ...(from.rowOffPx > 0 ? { fromRowOffPx: from.rowOffPx } : {}),
    ...(explicitTo && explicitTo.colOffPx > 0 ? { toColOffPx: explicitTo.colOffPx } : {}),
    ...(explicitTo && explicitTo.rowOffPx > 0 ? { toRowOffPx: explicitTo.rowOffPx } : {}),
    ...(!explicitTo && ext ? ext : {}),
  };
}

function extractShapeFillOrStroke(xml: string): {
  fill?: string;
  stroke?: string;
  prstGeom?: string;
} {
  const spPr = firstTag(xml, ["xdr:spPr", "spPr"]);
  if (!spPr) return {};
  const prst = firstTag(spPr.body, ["a:prstGeom", "prstGeom"]);
  const prstGeom = prst ? (getXmlAttr(prst.header, "prst") ?? undefined) : undefined;
  const ln = firstTag(spPr.body, ["a:ln", "ln"]);
  const strokeSrgb = ln ? firstTag(ln.body, ["a:srgbClr", "srgbClr"]) : undefined;
  const stroke = strokeSrgb ? normalizeArgb(getXmlAttr(strokeSrgb.header, "val")) : undefined;
  const withoutLn = ln ? spPr.body.replace(ln.header + ln.body, "") : spPr.body;
  const solid = firstTag(withoutLn, ["a:solidFill", "solidFill"]);
  const fillSrgb = solid ? firstTag(solid.body, ["a:srgbClr", "srgbClr"]) : undefined;
  const fill = fillSrgb ? normalizeArgb(getXmlAttr(fillSrgb.header, "val")) : undefined;
  return {
    ...(fill ? { fill } : {}),
    ...(stroke ? { stroke } : {}),
    ...(prstGeom ? { prstGeom } : {}),
  };
}

function extractShapeText(spBody: string): string {
  const txBody = firstTag(spBody, ["xdr:txBody", "txBody", "a:txBody"]);
  if (!txBody) return "";
  const paras = matchTagBlocks(txBody.body, "a:p");
  if (paras.length === 0) {
    return matchTagBlocks(txBody.body, "a:t")
      .map((t) => t.body)
      .join("");
  }
  return paras
    .map((p) =>
      matchTagBlocks(p.body, "a:t")
        .map((t) => t.body)
        .join(""),
    )
    .join("\n")
    .trim();
}

function readChildRelativeGeom(
  parent: ParsedAnchorGeometry,
  childXml: string,
  baseW: number,
  baseH: number,
  groupInfo: { chOffX: number; chOffY: number; chExtX: number; chExtY: number },
): ParsedAnchorGeometry | null {
  if (groupInfo.chExtX <= 0 || groupInfo.chExtY <= 0) return null;
  const off = firstTag(childXml, ["a:off", "off"]);
  const ext = firstTag(childXml, ["a:ext", "ext"]);
  if (!off || !ext) return null;
  const cw = Number.parseFloat(getXmlAttr(ext.header, "cx") ?? "0") || 0;
  const ch = Number.parseFloat(getXmlAttr(ext.header, "cy") ?? "0") || 0;
  if (cw <= 0 || ch <= 0) return null;
  const cx = Number.parseFloat(getXmlAttr(off.header, "x") ?? "0") || 0;
  const cy = Number.parseFloat(getXmlAttr(off.header, "y") ?? "0") || 0;
  const rx = Math.round(((cx - groupInfo.chOffX) / groupInfo.chExtX) * baseW);
  const ry = Math.round(((cy - groupInfo.chOffY) / groupInfo.chExtY) * baseH);
  return {
    fromCol: parent.fromCol,
    fromRow: parent.fromRow,
    toCol: parent.toCol,
    toRow: parent.toRow,
    fromColOffPx: (parent.fromColOffPx ?? 0) + rx,
    fromRowOffPx: (parent.fromRowOffPx ?? 0) + ry,
    ...(parent.absX !== undefined ? { absX: parent.absX + rx } : {}),
    ...(parent.absY !== undefined ? { absY: parent.absY + ry } : {}),
    widthPx: Math.round(Math.max(16, (cw / groupInfo.chExtX) * baseW)),
    heightPx: Math.round(Math.max(16, (ch / groupInfo.chExtY) * baseH)),
  };
}

function computeChildGeom(
  parent: ParsedAnchorGeometry,
  childXml: string,
  childIdx: number,
  groupInfo: { chOffX: number; chOffY: number; chExtX: number; chExtY: number; count: number },
): ParsedAnchorGeometry {
  const baseW =
    parent.widthPx ?? Math.max(80, (parent.toCol - parent.fromCol + 1) * DEFAULT_COL_PX);
  const baseH =
    parent.heightPx ?? Math.max(40, (parent.toRow - parent.fromRow + 1) * DEFAULT_ROW_PX);
  const mapped = readChildRelativeGeom(parent, childXml, baseW, baseH, groupInfo);
  if (mapped) return mapped;
  const slotW = Math.max(24, Math.round(baseW / Math.max(1, groupInfo.count)));
  return {
    ...parent,
    fromColOffPx: (parent.fromColOffPx ?? 0) + childIdx * slotW,
    widthPx: slotW,
    heightPx: baseH,
  };
}

function readGroupTransform(grpBody: string) {
  const grpSpPr = firstTag(grpBody, ["xdr:grpSpPr", "grpSpPr"]);
  const chOff = grpSpPr ? firstTag(grpSpPr.body, ["a:chOff", "chOff"]) : undefined;
  const chExt = grpSpPr ? firstTag(grpSpPr.body, ["a:chExt", "chExt"]) : undefined;
  return {
    chOffX: Number.parseFloat(chOff ? (getXmlAttr(chOff.header, "x") ?? "0") : "0") || 0,
    chOffY: Number.parseFloat(chOff ? (getXmlAttr(chOff.header, "y") ?? "0") : "0") || 0,
    chExtX: Number.parseFloat(chExt ? (getXmlAttr(chExt.header, "cx") ?? "0") : "0") || 0,
    chExtY: Number.parseFloat(chExt ? (getXmlAttr(chExt.header, "cy") ?? "0") : "0") || 0,
  };
}

/** Extracts all pics (including multiple inside `xdr:grpSp`) and shapes/textboxes from one anchor (#1691, #1692). */
export function extractAnchorPicsAndShapes(
  anchorBody: string,
  geom: ParsedAnchorGeometry,
  drawRels: Map<string, string>,
  hasEntry: (path: string) => boolean,
  images: XlsxSheetImage[],
  shapes: XlsxSheetShape[],
  warnings: string[],
): void {
  const grp = firstTag(anchorBody, ["xdr:grpSp", "grpSp"]);
  const scope = grp ? grp.body : anchorBody;
  const picBlocks = [...matchTagBlocks(scope, "xdr:pic"), ...matchTagBlocks(scope, "pic")];
  const spBlocks = [...matchTagBlocks(scope, "xdr:sp"), ...matchTagBlocks(scope, "sp")];
  const grpXf = grp ? readGroupTransform(grp.body) : { chOffX: 0, chOffY: 0, chExtX: 0, chExtY: 0 };
  const totalCount = picBlocks.length + spBlocks.length;

  picBlocks.forEach((pic, idx) => {
    const blip = firstTag(pic.body, ["a:blip", "blip"]);
    const rId = blip ? getXmlAttr(blip.header, "r:embed") : null;
    if (!rId) {
      warnings.push("Embedded worksheet image is missing relationship ID.");
      return;
    }
    const mediaPath = drawRels.get(rId);
    if (!mediaPath || !hasEntry(mediaPath)) {
      warnings.push(`Embedded worksheet image missing: ${mediaPath ?? rId}`);
      return;
    }
    const g = grp ? computeChildGeom(geom, pic.body, idx, { ...grpXf, count: totalCount }) : geom;
    images.push({ ...g, mediaPath });
  });

  spBlocks.forEach((sp, idx) => {
    const text = extractShapeText(sp.body);
    const style = extractShapeFillOrStroke(sp.body);
    if (!text && !style.fill && !style.stroke) return;
    const g = grp
      ? computeChildGeom(geom, sp.body, picBlocks.length + idx, { ...grpXf, count: totalCount })
      : geom;
    shapes.push({ ...g, text, ...style });
  });

  const cxn = firstTag(scope, ["xdr:cxnSp", "cxnSp"]);
  if (cxn && picBlocks.length === 0 && spBlocks.length === 0) {
    warnings.push("Sheet contains an unsupported connector drawing object.");
  }
}
