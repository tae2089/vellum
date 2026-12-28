import { documentWarnings } from "../../document-warnings.js";
import { lockOfficeParserPath, waitForOfficeWasmReady } from "../../worker/office-wasm-bridge.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import { openOfficeArchive } from "../office-parse-limits.js";
import { tryParsePptxSlideWithWasm } from "../office-wasm-helpers.js";
import type { ZipEntryMeta, ZipReadBudget } from "../office-zip.js";
import {
  appendBaseElements,
  emptyElements,
  hasVisibleAncestorShapes,
  loadSlideAncestors,
  type PptxCache,
  readTableStyles,
  resolveCachedAncestorElements,
  type SlideAncestors,
  slideColorContext,
} from "./pptx-ancestor-cache.js";
import { readCommentAuthors, readSlideComments } from "./pptx-comments.js";
import {
  appendPptxSummaryWarnings,
  appendUnsupportedPptxWarnings,
  hasAncestorEffects,
  hasUnsupportedEffects,
  markUnsupportedMedia,
} from "./pptx-effects.js";
import { supportedShape } from "./pptx-extra-presets.js";
import { collectSlidePathsWithCount, parseSlideSize } from "./pptx-helpers.js";
import { parsePptxRels, resolvePptxSlideJumpTargets } from "./pptx-links.js";
import {
  assertPptxArchiveBudget,
  loadPptxCharts,
  loadReferencedMedia,
} from "./pptx-parser-media.js";
import { shapeSlideBackgroundFill } from "./pptx-shape/background-style.js";
import { type PlaceholderBoxMap, type SlideElements, walkShapeTree } from "./pptx-shapes.js";
import {
  consumeShapeBudget,
  createPptxArchiveCache,
  createShapeBudget,
  getCachedPartBackground,
  getCachedStyleCascade,
  getCachedZipXml,
  type ParsePptxOptions,
  PPTX_MAX_SHAPES,
  type PptxParseStats,
  type PptxShapeBudget,
  resolveCachedThemeColors,
} from "./pptx-style-cache.js";
import { stripPptxAlternateContent } from "./pptx-style-refs.js";
import { type PptxThemeColors, parseSlideBackgroundRich } from "./pptx-theme.js";
import type { PptxParsedPresentation, PptxSlide, PptxTextBox } from "./pptx-types.js";

export { type ParsePptxOptions, PPTX_MAX_SHAPES };

function isSlideHidden(xml: string): boolean {
  const sld = matchTagBlocks(xml, "p:sld")[0];
  if (!sld) return false;
  const show = getXmlAttr(sld.header, "show")?.toLowerCase();
  return show === "0" || show === "false";
}

function shouldShowSlideMasterShapes(xml: string): boolean {
  const root = matchTagBlocks(xml, "p:sld")[0];
  if (!root) return true;
  const val = getXmlAttr(root.header, "showMasterSp")?.toLowerCase();
  return val !== "0" && val !== "false";
}

function pickSlideTitle(
  own: readonly PptxTextBox[],
  all: readonly PptxTextBox[],
  n: number,
): string {
  // Prefer title placeholder text for the outline title (#1476).
  const picked =
    own.find((b) => b.isTitle && b.paragraphs.some((p) => p.text.trim())) ??
    own.find((b) => b.paragraphs.some((p) => p.text.trim())) ??
    all[0];
  return picked?.paragraphs[0]?.text ?? `Slide ${n}`;
}

function parseFirstSlideNum(presXml: string): number {
  const tag = matchTagBlocks(presXml, "p:presentation")[0];
  const raw = tag ? Number.parseInt(getXmlAttr(tag.header, "firstSlideNum") ?? "1", 10) : 1;
  return Number.isFinite(raw) && raw >= 0 ? raw : 1;
}

function countSlideShapes(slide: PptxSlide): number {
  return (
    slide.textBoxes.length +
    slide.images.length +
    slide.tables.length +
    (slide.charts?.length ?? 0) +
    (slide.connectors?.length ?? 0)
  );
}

interface BuildSlideParams {
  slideIndex: number;
  displaySlideNumber: number;
  slideXml: string;
  presXml: string;
  rels: Map<string, string>;
  chartMap: Map<string, OoxmlChart>;
  ancestors: SlideAncestors;
  theme: PptxThemeColors;
  cache: PptxCache;
  shapeBudget: PptxShapeBudget;
  stats?: PptxParseStats;
  forceWasmDeck: boolean;
}

function buildSlideObject(p: BuildSlideParams): { slide: PptxSlide; parserPath: "ts" | "wasm" } {
  const { cache, shapeBudget, stats } = p;
  const { ancestors, theme, hasOverride } = slideColorContext(p.ancestors, p.theme, p.slideXml);
  // Respect showMasterSp on both slide AND layout (#1476).
  const showMaster =
    shouldShowSlideMasterShapes(p.slideXml) &&
    (!ancestors.layout.xml || ancestors.layout.showMasterShapes);
  const bgStyle =
    parseSlideBackgroundRich(p.slideXml, theme, p.rels) ??
    getCachedPartBackground(cache, "layout", ancestors.layout, ancestors.master.key, theme) ??
    getCachedPartBackground(cache, "master", ancestors.master, ancestors.master.key, theme);
  const bg = bgStyle?.color ?? "#ffffff";
  const slideBackgroundFill = shapeSlideBackgroundFill(
    p.slideXml,
    () => parseSlideSize(p.presXml),
    bgStyle,
  );
  const ancestorsHaveShapes = showMaster && hasVisibleAncestorShapes(ancestors);
  if (![ancestorsHaveShapes, hasOverride, slideBackgroundFill, bgStyle?.imagePath].some(Boolean)) {
    const wasmSlide = tryParsePptxSlideWithWasm(
      p.slideIndex,
      p.slideXml,
      bg,
      p.rels,
      p.forceWasmDeck,
    );
    if (wasmSlide) {
      consumeShapeBudget(shapeBudget, countSlideShapes(wasmSlide));
      return { slide: wasmSlide, parserPath: "wasm" as const };
    }
  }
  const styleCascade = getCachedStyleCascade(
    cache,
    p.presXml,
    ancestors.master,
    ancestors.layout,
    theme,
    stats,
  );
  const baseEls = emptyElements();
  const walkKey = `${ancestors.master.key}||${ancestors.layout.key}`;
  if (showMaster && ancestors.master.xml) {
    appendBaseElements(
      baseEls,
      resolveCachedAncestorElements({
        kind: "master",
        part: ancestors.master,
        cacheKey: walkKey,
        cache,
        chartMap: p.chartMap,
        theme,
        displaySlideNumber: p.displaySlideNumber,
        styleCascade,
        shapeBudget,
        stats,
      }),
    );
  }
  if (showMaster && ancestors.layout.xml) {
    appendBaseElements(
      baseEls,
      resolveCachedAncestorElements({
        kind: "layout",
        part: ancestors.layout,
        cacheKey: walkKey,
        cache,
        chartMap: p.chartMap,
        theme,
        displaySlideNumber: p.displaySlideNumber,
        styleCascade,
        shapeBudget,
        stats,
      }),
    );
  }
  const own = walkShapeTree(p.slideXml, {
    rels: p.rels,
    chartMap: p.chartMap,
    tableStyles: cache.tableStyles,
    theme,
    slideNumber: p.displaySlideNumber,
    layoutBoxes: ancestors.layout.boxes,
    masterBoxes: ancestors.master.boxes,
    layoutRels: ancestors.layout.rels,
    masterRels: ancestors.master.rels,
    slideBackgroundFill,
    styleCascade,
    shapeBudget,
    parseStats: stats,
  });
  const textBoxes = [...baseEls.textBoxes, ...own.textBoxes];
  const images = [...baseEls.images, ...own.images];
  const tables = [...baseEls.tables, ...own.tables];
  const charts = [...baseEls.charts, ...own.charts];
  const connectors = [...baseEls.connectors, ...own.connectors];
  const elements = [...baseEls.elements, ...own.elements];
  const title = pickSlideTitle(own.textBoxes, textBoxes, p.displaySlideNumber);
  return {
    parserPath: "ts" as const,
    slide: {
      slideIndex: p.slideIndex,
      title,
      backgroundColor: bg,
      ...(bgStyle?.gradient ? { backgroundGradient: bgStyle.gradient } : {}),
      ...(bgStyle?.imagePath
        ? { backgroundImagePath: bgStyle.imagePath, backgroundImageTile: bgStyle.imageTile }
        : {}),
      textBoxes,
      images,
      tables,
      ...(charts.length > 0 ? { charts } : {}),
      ...(connectors.length > 0 ? { connectors } : {}),
      ...(elements.length > 0 ? { elements } : {}),
    },
  };
}

async function parseSingleSlide(params: {
  authors: ReadonlyMap<string, string>;
  size: { width: number; height: number };
  bytes: Uint8Array;
  entries: ZipEntryMeta[];
  path: string;
  slideIndex: number;
  displaySlideNumber: number;
  presXml: string;
  chartMap: Map<string, OoxmlChart>;
  cache: PptxCache;
  budget: ZipReadBudget;
  shapeBudget: PptxShapeBudget;
  stats?: PptxParseStats;
  forceWasmDeck: boolean;
}): Promise<
  { status: "skip" | "hidden" } | { status: "ok"; slide: PptxSlide; parserPath: "ts" | "wasm" }
> {
  const rawSlide = await getCachedZipXml(
    params.bytes,
    params.entries,
    params.path,
    params.cache.xml,
    params.budget,
  );
  if (!rawSlide) return { status: "skip" };
  const slideXml = stripPptxAlternateContent(rawSlide);
  if (isSlideHidden(slideXml)) return { status: "hidden" };
  const file = params.path.split("/").pop() ?? "";
  const relsXml = await getCachedZipXml(
    params.bytes,
    params.entries,
    `ppt/slides/_rels/${file}.rels`,
    params.cache.xml,
    params.budget,
  );
  const rels = relsXml ? parsePptxRels(relsXml, "ppt/slides") : new Map<string, string>();
  const ancestors = await loadSlideAncestors(
    params.bytes,
    params.entries,
    rels,
    params.cache,
    params.budget,
    params.stats,
  );
  const theme = await resolveCachedThemeColors(
    params.bytes,
    params.entries,
    ancestors.master,
    params.cache,
    params.budget,
    params.stats,
  );
  const built = buildSlideObject({
    slideIndex: params.slideIndex,
    displaySlideNumber: params.displaySlideNumber,
    slideXml,
    presXml: params.presXml,
    rels,
    chartMap: params.chartMap,
    ancestors,
    theme,
    cache: params.cache,
    shapeBudget: params.shapeBudget,
    stats: params.stats,
    forceWasmDeck: params.forceWasmDeck,
  });
  const inherited =
    shouldShowSlideMasterShapes(slideXml) &&
    (!ancestors.layout.xml || ancestors.layout.showMasterShapes);
  if (
    hasUnsupportedEffects(slideXml) ||
    (inherited && [ancestors.layout, ancestors.master].some(hasAncestorEffects))
  )
    built.slide.hasUnsupportedEffects = true;
  markUnsupportedMedia(built.slide, slideXml, relsXml, rels, params.entries);
  const comments = await readSlideComments(
    (path) => getCachedZipXml(params.bytes, params.entries, path, params.cache.xml, params.budget),
    relsXml,
    rels,
    params.authors,
    params.slideIndex,
    params.size,
  );
  if (comments.length) built.slide.comments = comments;
  return { status: "ok", ...built };
}

export async function parsePptxArchive(
  bytes: Uint8Array,
  fileName: string,
  useFallbackLimits = false,
  options?: ParsePptxOptions,
): Promise<PptxParsedPresentation> {
  const { entries, budget } = openOfficeArchive(bytes, useFallbackLimits);
  assertPptxArchiveBudget(entries);
  const title = fileName.replace(/\.pptx$/i, "") || "Presentation";
  const { chartMap, chartWarnings } = await loadPptxCharts(entries, bytes, budget);
  const cache: PptxCache = createPptxArchiveCache<PlaceholderBoxMap, SlideElements>();
  const shapeBudget = createShapeBudget(options?.maxShapes ?? PPTX_MAX_SHAPES);
  const stats = options?.stats;
  const presXml = await getCachedZipXml(bytes, entries, "ppt/presentation.xml", cache.xml, budget);
  const size = parseSlideSize(presXml);
  const presRelsXml = await getCachedZipXml(
    bytes,
    entries,
    "ppt/_rels/presentation.xml.rels",
    cache.xml,
    budget,
  );
  const presRels = presRelsXml ? parsePptxRels(presRelsXml, "ppt") : new Map<string, string>();
  cache.tableStyles = await readTableStyles(bytes, entries, budget, cache, presRelsXml, presRels);
  const authors = await readCommentAuthors(
    bytes,
    entries,
    budget,
    cache.xml,
    presRelsXml,
    presRels,
  );
  const { slidePaths, duplicateCount } = collectSlidePathsWithCount(presXml, presRels, entries);
  const slides: PptxSlide[] = [];
  const visibleIndexByPath = new Map<string, number>();
  let hiddenCount = 0;
  let [usedWasm, usedTs] = [false, false];
  if (!(await waitForOfficeWasmReady())) lockOfficeParserPath("ts");
  const firstSlideNum = parseFirstSlideNum(presXml);
  for (let rawIdx = 0; rawIdx < slidePaths.length; rawIdx++) {
    const path = slidePaths[rawIdx] ?? "";
    const result = await parseSingleSlide({
      authors,
      size,
      bytes,
      entries,
      path,
      slideIndex: slides.length,
      displaySlideNumber: firstSlideNum + rawIdx,
      presXml,
      chartMap,
      cache,
      budget,
      shapeBudget,
      stats,
      forceWasmDeck: slidePaths.length >= 20,
    });
    if (result.status === "hidden") hiddenCount += 1;
    if (result.status !== "ok") continue;
    visibleIndexByPath.set(path.replace(/^\/+/, "").toLowerCase(), slides.length);
    usedWasm = usedWasm || result.parserPath === "wasm";
    usedTs = usedTs || result.parserPath === "ts";
    slides.push(result.slide);
  }
  if (stats) stats.totalShapes = shapeBudget.count;
  resolvePptxSlideJumpTargets(slides, visibleIndexByPath);
  const { media, warnings } = await loadReferencedMedia(bytes, entries, slides, budget);
  appendPptxSummaryWarnings(warnings, chartWarnings, duplicateCount, hiddenCount);
  appendUnsupportedPptxWarnings(warnings, slides);
  if (slides.some((s) => [...s.textBoxes, ...s.images].some((b) => !supportedShape(b.shapeType))))
    warnings.push(documentWarnings.pptxPreset);
  return {
    title,
    slideWidthPt: size.width,
    slideHeightPt: size.height,
    slides,
    media,
    parserPath: usedWasm && !usedTs ? "wasm" : "ts",
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
