import { mergeTabStops } from "./docx-table/tab-stops.js";
import type { DocxStyleDef, DocxTableStyleDef, DocxTableStyleRegion } from "./docx-types.js";

export const DOCX_MAX_STYLE_DEPTH = 32;

function mergeStyleDef(parent: DocxStyleDef, child: DocxStyleDef): DocxStyleDef {
  const tabs = mergeTabStops(parent.tabs, child.tabs);
  return {
    ...parent,
    ...child,
    headingLevel: child.headingLevel ?? parent.headingLevel,
    ...(tabs ? { tabs } : {}),
    // Borders merge side by side: a child style keeps the sides it does not mention.
    ...(parent.paraBorders || child.paraBorders
      ? { paraBorders: { ...parent.paraBorders, ...child.paraBorders } }
      : {}),
  };
}

interface StyleResolveCtx {
  raw: ReadonlyMap<string, DocxStyleDef>;
  docDefaults: DocxStyleDef;
  resolved: Map<string, DocxStyleDef>;
  depths: Map<string, number>;
  maxDepth: number;
  warnings: string[];
}

function pushUniqueStyleWarning(warnings: string[], msg: string): void {
  if (!warnings.includes(msg)) warnings.push(msg);
}

function markStyleOverCap(ctx: StyleResolveCtx, id: string): void {
  ctx.resolved.set(id, ctx.docDefaults);
  ctx.depths.set(id, ctx.maxDepth + 1);
  pushUniqueStyleWarning(
    ctx.warnings,
    `DOCX style inheritance depth exceeded limit (${ctx.maxDepth}) at "${id}" — applied default style.`,
  );
}

function unwindStyleChain(
  ctx: StyleResolveCtx,
  chain: readonly string[],
  startIdx: number,
  initialParent: DocxStyleDef,
  initialDepth: number,
): void {
  let parent = initialParent;
  let depth = initialDepth;
  for (let i = startIdx; i >= 0; i--) {
    const id = chain[i];
    if (!id) continue;
    const self = ctx.raw.get(id);
    if (!self) continue;
    if (depth > ctx.maxDepth) {
      markStyleOverCap(ctx, id);
      parent = ctx.docDefaults;
      depth = ctx.maxDepth + 1;
      continue;
    }
    const merged = mergeStyleDef(parent, self);
    ctx.resolved.set(id, merged);
    ctx.depths.set(id, depth);
    parent = merged;
    depth += 1;
  }
}

function resolveStyleCycle(
  ctx: StyleResolveCtx,
  chain: readonly string[],
  seenIdx: number,
  current: string,
): void {
  // Break circular inheritance in a single pass, resolving each cycle member once (#1397).
  pushUniqueStyleWarning(
    ctx.warnings,
    `DOCX style inheritance cycle detected at "${current}" — applied default style.`,
  );
  for (let i = chain.length - 1; i >= seenIdx; i--) {
    const cycId = chain[i];
    const cycSelf = cycId ? ctx.raw.get(cycId) : undefined;
    if (!cycId || !cycSelf) continue;
    ctx.resolved.set(cycId, mergeStyleDef(ctx.docDefaults, cycSelf));
    ctx.depths.set(cycId, 0);
  }
  const cycleEntry = chain[seenIdx];
  const entryStyle = (cycleEntry ? ctx.resolved.get(cycleEntry) : undefined) ?? ctx.docDefaults;
  unwindStyleChain(ctx, chain, seenIdx - 1, entryStyle, 1);
}

function resolveStyleIteratively(ctx: StyleResolveCtx, startId: string): void {
  if (ctx.resolved.has(startId)) return;
  const chain: string[] = [];
  const indexById = new Map<string, number>();
  let current: string | undefined = startId;

  while (current !== undefined) {
    const cached = ctx.resolved.get(current);
    if (cached) {
      unwindStyleChain(ctx, chain, chain.length - 1, cached, (ctx.depths.get(current) ?? 0) + 1);
      return;
    }
    const self = ctx.raw.get(current);
    if (!self) break;
    const seenIdx = indexById.get(current);
    if (seenIdx !== undefined) {
      resolveStyleCycle(ctx, chain, seenIdx, current);
      return;
    }
    if (chain.length > ctx.maxDepth) {
      markStyleOverCap(ctx, startId);
      return;
    }
    indexById.set(current, chain.length);
    chain.push(current);
    current = self.basedOn;
  }

  unwindStyleChain(ctx, chain, chain.length - 1, ctx.docDefaults, 0);
}

const defaultsOfMaps = new WeakMap<ReadonlyMap<string, DocxStyleDef>, DocxStyleDef>();

/** The `w:docDefaults` every style of a resolved map already carries. */
export function docDefaultsOf(styles: ReadonlyMap<string, DocxStyleDef>) {
  return defaultsOfMaps.get(styles);
}

/** Iteratively resolves `w:basedOn` style inheritance with a depth cap and single-pass cycle handling (#1397). */
export function resolveStyleMap(
  raw: ReadonlyMap<string, DocxStyleDef>,
  docDefaults: DocxStyleDef,
  maxDepth: number,
  warnings: string[],
): Map<string, DocxStyleDef> {
  const ctx: StyleResolveCtx = {
    raw,
    docDefaults,
    resolved: new Map<string, DocxStyleDef>(),
    depths: new Map<string, number>(),
    maxDepth: Math.max(0, maxDepth),
    warnings,
  };
  for (const id of raw.keys()) resolveStyleIteratively(ctx, id);
  defaultsOfMaps.set(ctx.resolved, docDefaults);
  return ctx.resolved;
}

function mergeRegion(
  parent: DocxTableStyleRegion | undefined,
  child: DocxTableStyleRegion | undefined,
): DocxTableStyleRegion | undefined {
  return parent || child ? { ...parent, ...child } : undefined;
}

function mergeParts(
  parent: DocxTableStyleDef["parts"],
  child: DocxTableStyleDef["parts"],
): DocxTableStyleDef["parts"] {
  if (!parent || !child) return child ?? parent;
  const merged = { ...parent };
  for (const key of Object.keys(child) as Array<keyof typeof child>) {
    merged[key] = { ...parent[key], ...child[key] };
  }
  return merged;
}

function mergeTableStyle(parent: DocxTableStyleDef, child: DocxTableStyleDef): DocxTableStyleDef {
  const whole = mergeRegion(parent.whole, child.whole);
  const firstRow = mergeRegion(parent.firstRow, child.firstRow);
  const band1H = mergeRegion(parent.band1H, child.band1H);
  const parts = mergeParts(parent.parts, child.parts);
  return {
    ...parent,
    ...child,
    ...(whole ? { whole } : {}),
    ...(firstRow ? { firstRow } : {}),
    ...(band1H ? { band1H } : {}),
    ...(parts ? { parts } : {}),
  };
}

/** Applies `w:basedOn` to table styles, region by region, with the same depth cap (#2784). */
export function resolveTableStyleMap(
  raw: ReadonlyMap<string, DocxTableStyleDef>,
  maxDepth: number,
  warnings: string[],
): Map<string, DocxTableStyleDef> {
  const resolved = new Map<string, DocxTableStyleDef>();
  for (const [id, own] of raw) {
    const chain = [own];
    const seen = new Set([id]);
    let parentId = own.basedOn;
    let parent = parentId === undefined ? undefined : raw.get(parentId);
    while (parentId !== undefined && parent) {
      if (seen.has(parentId) || chain.length > maxDepth) {
        const reason = seen.has(parentId) ? "cycle" : `depth over ${maxDepth}`;
        pushUniqueStyleWarning(
          warnings,
          `DOCX table style inheritance ${reason} at "${parentId}".`,
        );
        break;
      }
      seen.add(parentId);
      chain.push(parent);
      parentId = parent.basedOn;
      parent = parentId === undefined ? undefined : raw.get(parentId);
    }
    resolved.set(id, chain.reduceRight(mergeTableStyle));
  }
  return resolved;
}
