import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { emuToPt } from "./pptx-helpers.js";
import { parseTransformMeta } from "./pptx-style-refs.js";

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
  extW: number;
  extH: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
}

export function mapBoxThroughGroup(box: PptxBox, g: GroupTransform | null): PptxBox {
  if (!g) return box;
  const mx = g.offX + (box.x - g.chOffX) * g.scaleX;
  const my = g.offY + (box.y - g.chOffY) * g.scaleY;
  const mw = Math.max(0, box.width * g.scaleX);
  const mh = Math.max(0, box.height * g.scaleY);
  if (!g.rot && !g.flipH && !g.flipV) {
    return { x: mx, y: my, width: mw, height: mh };
  }
  const gcx = g.offX + g.extW / 2;
  const gcy = g.offY + g.extH / 2;
  const cx = mx + mw / 2;
  const cy = my + mh / 2;
  const dx = (cx - gcx) * (g.flipH ? -1 : 1);
  const dy = (cy - gcy) * (g.flipV ? -1 : 1);
  const rad = (g.rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = gcx + dx * cos - dy * sin;
  const ry = gcy + dx * sin + dy * cos;
  return { x: rx - mw / 2, y: ry - mh / 2, width: mw, height: mh };
}

export function applyGroupMeta(
  meta: { rot?: number; flipH?: boolean; flipV?: boolean },
  group?: GroupTransform | null,
): { rot?: number; flipH?: boolean; flipV?: boolean } {
  if (!group || (!group.rot && !group.flipH && !group.flipV)) return meta;
  const flipH = Boolean(meta.flipH) !== group.flipH;
  const flipV = Boolean(meta.flipV) !== group.flipV;
  // Single-axis group flip mirrors the child's rotation angle (#1518).
  const mirrored = group.flipH !== group.flipV;
  const rot = (mirrored ? -(meta.rot ?? 0) : (meta.rot ?? 0)) + group.rot;
  return {
    ...(rot !== 0 ? { rot } : {}),
    ...(flipH ? { flipH: true } : {}),
    ...(flipV ? { flipV: true } : {}),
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
  const meta = parseTransformMeta(grpSpPrXml);
  return {
    offX,
    offY,
    chOffX,
    chOffY,
    scaleX: chExtW > 0 && extW > 0 ? extW / chExtW : 1,
    scaleY: chExtH > 0 && extH > 0 ? extH / chExtH : 1,
    extW: extW > 0 ? extW : chExtW,
    extH: extH > 0 ? extH : chExtH,
    rot: meta.rot ?? 0,
    flipH: Boolean(meta.flipH),
    flipV: Boolean(meta.flipV),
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
    { x: local.offX, y: local.offY, width: local.extW, height: local.extH },
    parent,
  );
  return {
    offX: mappedOrigin.x,
    offY: mappedOrigin.y,
    chOffX: local.chOffX,
    chOffY: local.chOffY,
    scaleX: parent.scaleX * local.scaleX,
    scaleY: parent.scaleY * local.scaleY,
    extW: mappedOrigin.width,
    extH: mappedOrigin.height,
    rot: parent.rot + (parent.flipH !== parent.flipV ? -local.rot : local.rot),
    flipH: parent.flipH !== local.flipH,
    flipV: parent.flipV !== local.flipV,
  };
}
