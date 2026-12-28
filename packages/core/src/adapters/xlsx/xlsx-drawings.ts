import { documentWarnings } from "../../document-warnings.js";
import { isSafeExternalUrl } from "../../url-policy.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import {
  assertOfficeXmlDepth,
  XLSX_MAX_ANCHOR_EMPTY_PAGES,
  XLSX_MAX_COLS,
  XLSX_MAX_ROWS,
} from "../office-limits.js";
import { parsePictureStyle } from "../office-picture.js";
import { matchBalancedTags, visitOfficeTags } from "../office-xml-balance.js";
import { normalizeArgb } from "./xlsx-colors.js";
import { parseShapeStyle, xlsxShapeBrushXml } from "./xlsx-shape.js";
import type { XlsxSheet, XlsxSheetImage, XlsxSheetShape } from "./xlsx-types.js";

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
  outOfBounds?: boolean;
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
): { col: number; row: number; colOffPx: number; rowOffPx: number; outOfBounds: boolean } | null {
  const block = firstTag(xml, tagNames);
  if (!block) return null;
  const colRaw = firstTag(block.body, ["xdr:col", "col"])?.body ?? "0";
  const rowRaw = firstTag(block.body, ["xdr:row", "row"])?.body ?? "0";
  const colNum = Number.parseInt(colRaw.trim(), 10);
  const rowNum = Number.parseInt(rowRaw.trim(), 10);
  const col = Number.isFinite(colNum) ? colNum : 0;
  const row = Number.isFinite(rowNum) ? rowNum : 0;
  const outOfBounds = col < 0 || col >= XLSX_MAX_COLS || row < 0 || row >= XLSX_MAX_ROWS;
  return {
    col,
    row,
    colOffPx: readOffPx(block.body, ["xdr:colOff", "colOff"]),
    rowOffPx: readOffPx(block.body, ["xdr:rowOff", "rowOff"]),
    outOfBounds,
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
  const rawX = pos ? Number.parseFloat(getXmlAttr(pos.header, "x") ?? "0") : 0;
  const rawY = pos ? Number.parseFloat(getXmlAttr(pos.header, "y") ?? "0") : 0;
  const finitePos = Number.isFinite(rawX) && Number.isFinite(rawY) && rawX >= 0 && rawY >= 0;
  const absX = finitePos ? Math.round(rawX / EMU_PER_PX) : 0;
  const absY = finitePos ? Math.round(rawY / EMU_PER_PX) : 0;
  const ext = readExtPx(anchorBody) ?? { widthPx: 120, heightPx: 80 };
  const toCol = Math.max(0, Math.ceil((absX + ext.widthPx) / DEFAULT_COL_PX) - 1);
  const toRow = Math.max(0, Math.ceil((absY + ext.heightPx) / DEFAULT_ROW_PX) - 1);
  const outOfBounds = !finitePos || toCol >= XLSX_MAX_COLS || toRow >= XLSX_MAX_ROWS;
  return {
    fromCol: 0,
    fromRow: 0,
    toCol,
    toRow,
    absX,
    absY,
    widthPx: ext.widthPx,
    heightPx: ext.heightPx,
    ...(outOfBounds ? { outOfBounds: true } : {}),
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
    outOfBounds: false,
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
  const outOfBounds =
    from.outOfBounds ||
    Boolean(explicitTo?.outOfBounds) ||
    toCol < 0 ||
    toCol >= XLSX_MAX_COLS ||
    toRow < 0 ||
    toRow >= XLSX_MAX_ROWS;
  return {
    fromCol: from.col,
    fromRow: from.row,
    toCol,
    toRow,
    ...(from.colOffPx > 0 ? { fromColOffPx: from.colOffPx } : {}),
    ...(from.rowOffPx > 0 ? { fromRowOffPx: from.rowOffPx } : {}),
    // Zero is the leading edge of the destination cell, not the far edge.
    ...(explicitTo ? { toColOffPx: explicitTo.colOffPx, toRowOffPx: explicitTo.rowOffPx } : {}),
    ...(!explicitTo && ext ? ext : {}),
    ...(outOfBounds ? { outOfBounds: true } : {}),
  };
}

/** Returns whether an anchor lies strictly within Excel row/column limits (#1391). */
export function isAnchorWithinExcelBounds(geom: ParsedAnchorGeometry): boolean {
  return (
    !geom.outOfBounds &&
    geom.fromCol >= 0 &&
    geom.fromCol < XLSX_MAX_COLS &&
    geom.toCol >= 0 &&
    geom.toCol < XLSX_MAX_COLS &&
    geom.fromRow >= 0 &&
    geom.fromRow < XLSX_MAX_ROWS &&
    geom.toRow >= 0 &&
    geom.toRow < XLSX_MAX_ROWS
  );
}

/** Computes the maximum row allowed for anchor expansion based on content rows (#1391). */
export function computeMaxAnchorRow(sheet: XlsxSheet): number {
  const rowsPerPage = sheet.printArea || sheet.manualRowBreaks?.length ? 40 : 400;
  const contentPages = Math.ceil(Math.max(1, sheet.rows) / rowsPerPage);
  return Math.min(
    XLSX_MAX_ROWS - 1,
    (contentPages + XLSX_MAX_ANCHOR_EMPTY_PAGES) * rowsPerPage - 1,
  );
}

/** Filters out anchors exceeding Excel limits or empty-page expansion caps with warnings (#1391). */
export function filterAnchorsForSheetBounds<
  T extends { fromCol: number; fromRow: number; toCol: number; toRow: number },
>(
  sheetName: string,
  items: readonly T[],
  label: string,
  maxAllowedRow: number,
  warnings: string[],
): T[] {
  const kept: T[] = [];
  for (const item of items) {
    const outOfExcel =
      item.fromCol < 0 ||
      item.toCol < 0 ||
      item.fromCol >= XLSX_MAX_COLS ||
      item.toCol >= XLSX_MAX_COLS ||
      item.fromRow < 0 ||
      item.toRow < 0 ||
      item.fromRow >= XLSX_MAX_ROWS ||
      item.toRow >= XLSX_MAX_ROWS;
    if (outOfExcel) {
      warnings.push(
        `Sheet "${sheetName}": skipped ${label} outside Excel limits (${XLSX_MAX_COLS} cols, ${XLSX_MAX_ROWS} rows).`,
      );
      continue;
    }
    if (item.fromRow > maxAllowedRow || item.toRow > maxAllowedRow) {
      warnings.push(
        `Sheet "${sheetName}": skipped ${label} at row ${item.toRow + 1} (exceeds empty-page expansion cap at row ${maxAllowedRow + 1}).`,
      );
      continue;
    }
    kept.push(item);
  }
  return kept;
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
  const solid = firstTag(xlsxShapeBrushXml(spPr.body, ln), ["a:solidFill", "solidFill"]);
  const fillSrgb = solid ? firstTag(solid.body, ["a:srgbClr", "srgbClr"]) : undefined;
  const fill = fillSrgb ? normalizeArgb(getXmlAttr(fillSrgb.header, "val")) : undefined;
  return {
    ...(fill ? { fill } : {}),
    ...(stroke ? { stroke } : {}),
    ...(prstGeom ? { prstGeom } : {}),
  };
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

/** Read nonvisual visibility before extracting geometry, including inherited group visibility. */
function hiddenDrawingStarts(xml: string): Set<number> {
  const hidden = new Set<number>();
  if (!xml.includes("hidden")) return hidden;
  const stack: Array<{ kind: string; start: number }> = [];
  visitOfficeTags(xml, (tag, attrs, start, closing, selfClosing) => {
    const kind = tag.slice(tag.lastIndexOf(":") + 1);
    const parent = stack.at(-1);
    if (
      kind === "cNvPr" &&
      !closing &&
      parent &&
      /^(?:1|true)$/.test(getXmlAttr(attrs, "hidden") ?? "")
    ) {
      hidden.add(parent.start);
    }
    if (kind !== "sp" && kind !== "pic" && kind !== "grpSp") return;
    if (closing) {
      if (parent?.kind === kind) stack.pop();
    } else if (!selfClosing) {
      if (parent && hidden.has(parent.start)) hidden.add(start);
      assertOfficeXmlDepth(stack.length + 1);
      stack.push({ kind, start });
    }
  });
  return hidden;
}

function shapeHref(xml: string, rels: ReadonlyMap<string, string>): string | undefined {
  if (!xml.includes("hlinkClick")) return undefined;
  const meta = firstTag(xml, ["cNvPr"]);
  const link = meta && firstTag(meta.body, ["hlinkClick"]);
  const id = link && getXmlAttr(link.header, "r:id");
  const url = id ? rels.get(id) : undefined;
  return url && isSafeExternalUrl(url) ? url : undefined;
}

/** Reads what a worksheet shape shows; `undefined` when it has nothing to paint. */
export function readDrawingShape(xml: string, resolvePicture: (id: string) => string | undefined) {
  const shape = parseShapeStyle(xml, resolvePicture);
  const style = extractShapeFillOrStroke(xml);
  const hasBullet = shape.textBox.paragraphs.some((para) => para.pictureBullet);
  const visible = shape.text || shape.gradient || style.fill || style.stroke || hasBullet;
  return visible ? { ...shape, ...style } : undefined;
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
  const hidden = hiddenDrawingStarts(anchorBody);
  const grp = matchBalancedTags(anchorBody, ["grpSp"], { allowPrefix: true })[0];
  if (grp && hidden.has(grp.start)) return;
  const scope = grp ? grp.body : anchorBody;
  const scopeOffset = grp?.openEnd ?? 0;
  const picBlocks = matchTagBlocks(scope, "pic");
  const spBlocks = matchTagBlocks(scope, "sp");
  const grpXf = grp ? readGroupTransform(grp.body) : { chOffX: 0, chOffY: 0, chExtX: 0, chExtY: 0 };
  const totalCount = picBlocks.length + spBlocks.length;

  picBlocks.forEach((pic, idx) => {
    if (hidden.has(scopeOffset + pic.start)) return;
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
    images.push({ ...g, mediaPath, style: parsePictureStyle(pic.body, drawRels) });
  });

  spBlocks.forEach((sp, idx) => {
    if (hidden.has(scopeOffset + sp.start)) return;
    const shape = readDrawingShape(sp.body, (id) => {
      const path = drawRels.get(id);
      return path?.toLowerCase().startsWith("xl/media/") && hasEntry(path) ? path : undefined;
    });
    if (!shape) return;
    const g = grp
      ? computeChildGeom(geom, sp.body, picBlocks.length + idx, { ...grpXf, count: totalCount })
      : geom;
    shapes.push({ ...g, ...shape, href: shapeHref(sp.body, drawRels) });
  });

  const cxn = firstTag(scope, ["xdr:cxnSp", "cxnSp"]);
  if (cxn && picBlocks.length === 0 && spBlocks.length === 0) {
    warnings.push(documentWarnings.xlsxConnector);
  }
}
