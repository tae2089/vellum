import { getXmlAttr, matchTagBlocks } from "../../docx/docx-xml.js";
import { type GroupTransform, mapBoxThroughGroup, type PptxBox } from "../pptx-group.js";
import { emuToPt } from "../pptx-helpers.js";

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

interface PlaceholderMap<T> {
  byIdx: Map<string, T>;
  byType: Map<string, T>;
}

export interface PlaceholderBoxMap extends PlaceholderMap<PptxBox> {
  paint?: PlaceholderMap<string>;
}

const DEFAULT_BOX: PptxBox = { x: 40, y: 40, width: 640, height: 120 };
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
  const paint = { byIdx: new Map<string, string>(), byType: new Map<string, string>() };
  for (const sp of matchTagBlocks(xml, "p:sp")) {
    const ref = extractPlaceholderRef(sp.body);
    if (!ref) continue;
    if (ref.idx && !paint.byIdx.has(ref.idx)) paint.byIdx.set(ref.idx, sp.body);
    if (ref.type && !paint.byType.has(ref.type)) paint.byType.set(ref.type, sp.body);
    const box = parseOptionalTransform(sp.body);
    if (!box) continue;
    if (ref.idx && !byIdx.has(ref.idx)) byIdx.set(ref.idx, box);
    if (ref.type && !byType.has(ref.type)) byType.set(ref.type, box);
  }
  return { byIdx, byType, paint };
}

export function lookupPlaceholder<T>(
  ref: { type: string | null; idx: string | null },
  map: PlaceholderMap<T> | undefined,
): T | null {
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
    const inherited = lookupPlaceholder(ref, layoutBoxes) ?? lookupPlaceholder(ref, masterBoxes);
    if (inherited) return inherited;
  }
  return mapBoxThroughGroup({ ...DEFAULT_BOX }, group ?? null);
}
