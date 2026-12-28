import type { OoxmlChart } from "../office-charts-omml.js";
import type { ZipEntryMeta, ZipReadBudget } from "../office-zip.js";
import { relatedPart } from "./pptx-comments.js";
import {
  type PptxTableStyleCatalog,
  readPptxTableStyleCatalog,
} from "./pptx-shape/custom-table-style.js";
import { readFillPictureRelationships } from "./pptx-shape/theme-background-rels.js";
import {
  collectPlaceholderBoxes,
  type PlaceholderBoxMap,
  type SlideElements,
  walkShapeTree,
} from "./pptx-shapes.js";
import {
  type CachedPart,
  consumeShapeBudget,
  getCachedZipXml,
  loadCachedPart,
  type PptxArchiveCache,
  type PptxParseStats,
  type PptxShapeBudget,
} from "./pptx-style-cache.js";
import type { PptxTextStyleCascade } from "./pptx-text-styles.js";
import { type PptxThemeColors, resolveSlideColorMap } from "./pptx-theme.js";
import type { PptxTextBox } from "./pptx-types.js";

export type PptxCache = PptxArchiveCache<PlaceholderBoxMap, SlideElements> & {
  tableStyles?: PptxTableStyleCatalog;
};

export async function readTableStyles(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  budget: ZipReadBudget,
  cache: PptxCache,
  relsXml: string,
  rels: ReadonlyMap<string, string>,
): Promise<PptxTableStyleCatalog> {
  const path = relatedPart(relsXml, rels, "tableStyles") ?? "ppt/tableStyles.xml";
  const xml = await getCachedZipXml(bytes, entries, path, cache.xml, budget);
  const images = await readFillPictureRelationships(
    path,
    (target) => getCachedZipXml(bytes, entries, target, cache.xml, budget),
    xml,
  );
  return readPptxTableStyleCatalog(xml, images);
}

export function emptyElements(): SlideElements {
  return { textBoxes: [], images: [], tables: [], charts: [], connectors: [], elements: [] };
}

export function appendBaseElements(target: SlideElements, src: SlideElements): void {
  target.textBoxes.push(...src.textBoxes);
  target.images.push(...src.images);
  target.connectors.push(...src.connectors);
  target.elements.push(...src.elements);
}

const LAYOUT_PATH_RE = /slidelayouts\/slideLayout\d+\.xml$/i;
const MASTER_PATH_RE = /slidemasters\/slideMaster\d+\.xml$/i;

export interface SlideAncestors {
  layout: CachedPart<PlaceholderBoxMap>;
  master: CachedPart<PlaceholderBoxMap>;
}

export function hasVisibleAncestorShapes(parts: SlideAncestors): boolean {
  return parts.master.hasVisibleShapes || parts.layout.hasVisibleShapes;
}

/** Backgrounds, text styles and ancestor shapes cache resolved colors by mapping variant. */
export function slideColorContext(
  source: SlideAncestors,
  masterTheme: PptxThemeColors,
  slideXml: string,
) {
  const override = resolveSlideColorMap(masterTheme, slideXml, source.layout.xml);
  if (!override) return { ancestors: source, theme: masterTheme, hasOverride: false };
  const variant = (part: CachedPart<PlaceholderBoxMap>) => ({
    ...part,
    key: `${part.key}#${override.key}`,
  });
  return {
    ancestors: { layout: variant(source.layout), master: variant(source.master) },
    theme: override.theme,
    hasOverride: true,
  };
}

export async function loadSlideAncestors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  rels: Map<string, string>,
  cache: PptxCache,
  budget: ZipReadBudget,
  stats?: PptxParseStats,
): Promise<SlideAncestors> {
  const layoutPath = [...rels.values()].find((v) => LAYOUT_PATH_RE.test(v));
  const layout = await loadCachedPart({
    bytes,
    entries,
    path: layoutPath,
    baseDir: "ppt/slideLayouts",
    rootTag: "p:sldLayout",
    linkedRe: MASTER_PATH_RE,
    partCache: cache.layouts,
    xmlCache: cache.xml,
    budget,
    collectBoxes: collectPlaceholderBoxes,
    onParse: stats ? () => (stats.layoutXmlParses += 1) : undefined,
  });
  const master = await loadCachedPart({
    bytes,
    entries,
    path: layout.linkedPath,
    baseDir: "ppt/slideMasters",
    rootTag: "p:sldMaster",
    linkedRe: /\/theme\/theme\d+\.xml$/i,
    partCache: cache.masters,
    xmlCache: cache.xml,
    budget,
    collectBoxes: collectPlaceholderBoxes,
    onParse: stats ? () => (stats.masterXmlParses += 1) : undefined,
  });
  return { layout, master };
}

function hasAnyJumpTarget(els: SlideElements): boolean {
  return els.textBoxes.some((tb) =>
    tb.paragraphs.some((p) => p.runs?.some((r) => Boolean(r.destSlidePath))),
  );
}

function cloneElementsForJumpTargets(els: SlideElements): SlideElements {
  const boxMap = new Map<PptxTextBox, PptxTextBox>();
  const textBoxes = els.textBoxes.map((tb) => {
    const cloned: PptxTextBox = {
      ...tb,
      paragraphs: tb.paragraphs.map((p) =>
        p.runs ? { ...p, runs: p.runs.map((r) => ({ ...r })) } : p,
      ),
    };
    boxMap.set(tb, cloned);
    return cloned;
  });
  return {
    ...els,
    textBoxes,
    elements: els.elements.map((el) =>
      el.kind === "textBox" ? { kind: "textBox", item: boxMap.get(el.item) ?? el.item } : el,
    ),
  };
}

function recordAncestorStat(
  stats: PptxParseStats | undefined,
  kind: "master" | "layout",
  event: "hit" | "walk",
): void {
  if (!stats) return;
  if (kind === "master") {
    stats[event === "hit" ? "masterShapeCacheHits" : "masterShapeWalks"] += 1;
  } else {
    stats[event === "hit" ? "layoutShapeCacheHits" : "layoutShapeWalks"] += 1;
  }
}

export function resolveCachedAncestorElements(params: {
  kind: "master" | "layout";
  part: CachedPart<PlaceholderBoxMap>;
  cacheKey: string;
  cache: PptxCache;
  chartMap: Map<string, OoxmlChart>;
  theme: PptxThemeColors;
  displaySlideNumber: number;
  styleCascade: PptxTextStyleCascade;
  shapeBudget: PptxShapeBudget;
  stats?: PptxParseStats;
}): SlideElements {
  const elCache =
    params.kind === "master" ? params.cache.masterElements : params.cache.layoutElements;
  const hit = !params.part.hasSlideNum ? elCache.get(params.cacheKey) : undefined;
  if (hit) {
    consumeShapeBudget(params.shapeBudget, hit.nodeCount);
    recordAncestorStat(params.stats, params.kind, "hit");
    return hit.hasJumpTargets ? cloneElementsForJumpTargets(hit.elements) : hit.elements;
  }
  const before = params.shapeBudget.count;
  const walked = walkShapeTree(params.part.xml, {
    rels: params.part.rels,
    chartMap: params.chartMap,
    tableStyles: params.cache.tableStyles,
    theme: params.theme,
    slideNumber: params.displaySlideNumber,
    styleCascade: params.styleCascade,
    skipPlaceholders: true,
    shapeBudget: params.shapeBudget,
    parseStats: params.stats,
  });
  recordAncestorStat(params.stats, params.kind, "walk");
  if (!params.part.hasSlideNum) {
    elCache.set(params.cacheKey, {
      elements: walked,
      nodeCount: params.shapeBudget.count - before,
      hasJumpTargets: hasAnyJumpTarget(walked),
    });
  }
  return walked;
}
