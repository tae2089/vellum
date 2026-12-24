import type { DxfBlockDef, DxfEntity, DxfInsertRef, DxfPoint, RawDxfItem } from "./dxf-parser.js";

const MAX_INSERT_DEPTH = 8;

function transformPoint(
  px: number,
  py: number,
  baseX: number,
  baseY: number,
  ins: DxfInsertRef,
): DxfPoint {
  const sx = (px - baseX) * ins.scaleX;
  const sy = (py - baseY) * ins.scaleY;
  const rad = (ins.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return { x: ins.x + sx * cos - sy * sin, y: ins.y + sx * sin + sy * cos };
}

function transformEntity(e: DxfEntity, baseX: number, baseY: number, ins: DxfInsertRef): DxfEntity {
  const tp = (x: number, y: number) => transformPoint(x, y, baseX, baseY, ins);
  const layer = e.layer && e.layer !== "0" ? e.layer : ins.layer;
  const withLayer = <T extends object>(base: T) => (layer ? { ...base, layer } : base);
  const avgScale = (Math.abs(ins.scaleX) + Math.abs(ins.scaleY)) / 2;
  if (e.kind === "line") {
    const p1 = tp(e.x1, e.y1);
    const p2 = tp(e.x2, e.y2);
    return withLayer({ kind: "line" as const, x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y });
  }
  if (e.kind === "circle") {
    const c = tp(e.cx, e.cy);
    return withLayer({
      kind: "circle" as const,
      cx: c.x,
      cy: c.y,
      r: Math.max(0.1, e.r * avgScale),
    });
  }
  if (e.kind === "arc") {
    const c = tp(e.cx, e.cy);
    return withLayer({
      kind: "arc" as const,
      cx: c.x,
      cy: c.y,
      r: Math.max(0.1, e.r * avgScale),
      startDeg: e.startDeg + ins.rotationDeg,
      endDeg: e.endDeg + ins.rotationDeg,
    });
  }
  if (e.kind === "lwpolyline") {
    return withLayer({
      kind: "lwpolyline" as const,
      points: e.points.map((p) => tp(p.x, p.y)),
      closed: e.closed,
    });
  }
  const pt = tp(e.x, e.y);
  return withLayer({
    kind: "text" as const,
    x: pt.x,
    y: pt.y,
    height: Math.max(1, e.height * Math.abs(ins.scaleY)),
    text: e.text,
  });
}

function composeInsert(
  item: DxfInsertRef,
  baseX: number,
  baseY: number,
  parent: DxfInsertRef | null,
): DxfInsertRef {
  if (!parent) return item;
  const pt = transformPoint(item.x, item.y, baseX, baseY, parent);
  return {
    ...item,
    x: pt.x,
    y: pt.y,
    scaleX: item.scaleX * parent.scaleX,
    scaleY: item.scaleY * parent.scaleY,
    rotationDeg: item.rotationDeg + parent.rotationDeg,
    layer: item.layer && item.layer !== "0" ? item.layer : parent.layer,
  };
}

/** Recursively expands DXF `INSERT` references into transformed concrete entities. */
export function expandInsertItems(
  items: readonly RawDxfItem[],
  blocks: ReadonlyMap<string, DxfBlockDef>,
  baseX: number,
  baseY: number,
  ins: DxfInsertRef | null,
  out: DxfEntity[],
  stack: Set<string>,
  depth: number,
): void {
  if (depth > MAX_INSERT_DEPTH) return;
  for (const item of items) {
    if (item.kind !== "insert") {
      out.push(ins ? transformEntity(item, baseX, baseY, ins) : item);
      continue;
    }
    const def = blocks.get(item.blockName);
    if (!def || stack.has(item.blockName)) continue;
    const effective = composeInsert(item, baseX, baseY, ins);
    stack.add(item.blockName);
    expandInsertItems(def.items, blocks, def.baseX, def.baseY, effective, out, stack, depth + 1);
    stack.delete(item.blockName);
  }
}
