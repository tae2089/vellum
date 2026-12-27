import { VellumError } from "../../errors.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import { openOfficeArchive } from "../office-parse-limits.js";
import { tryParsePptxSlideWithWasm } from "../office-wasm-helpers.js";
import {
  readZipEntryBytes,
  readZipEntryText,
  ZIP_MAX_ENTRY_BYTES,
  ZIP_MAX_TOTAL_BYTES,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { collectSlidePathsWithCount, findEntry, parseSlideSize } from "./pptx-helpers.js";
import { parsePptxRels, resolvePptxSlideJumpTargets } from "./pptx-links.js";
import { collectPlaceholderBoxes, type PlaceholderBoxMap, walkShapeTree } from "./pptx-shapes.js";
import { buildPptxTextStyleCascade } from "./pptx-text-styles.js";
import { type PptxThemeColors, parseSlideBackgroundRich, parseThemeColors } from "./pptx-theme.js";
import type { PptxParsedPresentation, PptxSlide } from "./pptx-types.js";

interface SlideAncestors {
  layoutXml: string;
  layoutRels: Map<string, string>;
  layoutBoxes?: PlaceholderBoxMap;
  masterXml: string;
  masterRels: Map<string, string>;
  masterBoxes?: PlaceholderBoxMap;
}

async function loadOptionalXml(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  path: string | undefined,
  budget: ZipReadBudget,
): Promise<string> {
  if (!path) return "";
  const entry = findEntry(entries, path);
  return entry ? readZipEntryText(bytes, entry, { budget }) : "";
}

async function loadSlideAncestors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  rels: Map<string, string>,
  xmlCache: Map<string, string>,
  budget: ZipReadBudget,
): Promise<SlideAncestors> {
  const getXml = async (path: string | undefined): Promise<string> => {
    if (!path) return "";
    const key = path.toLowerCase();
    const cached = xmlCache.get(key);
    if (cached !== undefined) return cached;
    const text = await loadOptionalXml(bytes, entries, path, budget);
    xmlCache.set(key, text);
    return text;
  };
  const layoutPath = [...rels.values()].find((v) => /slidelayouts\/slideLayout\d+\.xml$/i.test(v));
  const layoutXml = await getXml(layoutPath);
  const layoutFile = layoutPath?.split("/").pop() ?? "";
  const layoutRelsXml = layoutFile ? await getXml(`ppt/slideLayouts/_rels/${layoutFile}.rels`) : "";
  const layoutRels = layoutRelsXml ? parsePptxRels(layoutRelsXml, "ppt/slideLayouts") : new Map();
  const masterPath = [...layoutRels.values()].find((v) =>
    /slidemasters\/slideMaster\d+\.xml$/i.test(v),
  );
  const masterXml = await getXml(masterPath);
  const masterFile = masterPath?.split("/").pop() ?? "";
  const masterRelsXml = masterFile ? await getXml(`ppt/slideMasters/_rels/${masterFile}.rels`) : "";
  const masterRels = masterRelsXml ? parsePptxRels(masterRelsXml, "ppt/slideMasters") : new Map();
  return {
    layoutXml,
    layoutRels,
    ...(layoutXml ? { layoutBoxes: collectPlaceholderBoxes(layoutXml) } : {}),
    masterXml,
    masterRels,
    ...(masterXml ? { masterBoxes: collectPlaceholderBoxes(masterXml) } : {}),
  };
}

function isSlideHidden(xml: string): boolean {
  const sld = matchTagBlocks(xml, "p:sld")[0];
  if (!sld) return false;
  const show = getXmlAttr(sld.header, "show")?.toLowerCase();
  return show === "0" || show === "false";
}

function shouldShowMasterShapes(xml: string, tag = "p:sld"): boolean {
  const root = matchTagBlocks(xml, tag)[0];
  if (!root) return true;
  const val = getXmlAttr(root.header, "showMasterSp")?.toLowerCase();
  return val !== "0" && val !== "false";
}

async function resolveThemeColors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  masterXml: string,
  masterRels: ReadonlyMap<string, string>,
  budget: ZipReadBudget,
): Promise<PptxThemeColors> {
  // Follow the slide master's linked theme before falling back to theme1.xml (#1456).
  const linkedThemePath = [...masterRels.values()].find((v) =>
    /\/theme\/theme\d+\.xml$/i.test(`/${v.replace(/^\/+/, "")}`),
  );
  const themeEntry =
    (linkedThemePath ? findEntry(entries, linkedThemePath) : undefined) ??
    entries.find((e) => /^ppt\/theme\/theme1\.xml$/i.test(e.name)) ??
    entries.find((e) => /^ppt\/theme\/theme\d+\.xml$/i.test(e.name));
  const themeXml = themeEntry ? await readZipEntryText(bytes, themeEntry, { budget }) : "";
  return parseThemeColors(themeXml, masterXml || undefined);
}

function hasVisibleShapes(xml: string): boolean {
  return /<p:(?:sp|pic|graphicFrame|cxnSp)\b/.test(xml);
}

function pickSlideTitle(
  own: readonly PptxSlide["textBoxes"][number][],
  all: readonly PptxSlide["textBoxes"][number][],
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

function buildSlideObject(
  slideIndex: number,
  displaySlideNumber: number,
  slideXml: string,
  presXml: string,
  rels: Map<string, string>,
  chartMap: Map<string, OoxmlChart>,
  ancestors: SlideAncestors,
  theme: PptxThemeColors,
  forceWasmDeck = false,
): PptxSlide {
  // Respect showMasterSp on both slide AND layout (#1476).
  const showMaster =
    shouldShowMasterShapes(slideXml, "p:sld") &&
    (!ancestors.layoutXml || shouldShowMasterShapes(ancestors.layoutXml, "p:sldLayout"));
  const bgStyle =
    parseSlideBackgroundRich(slideXml, theme, rels) ??
    parseSlideBackgroundRich(ancestors.layoutXml, theme, ancestors.layoutRels) ??
    parseSlideBackgroundRich(ancestors.masterXml, theme, ancestors.masterRels);
  const bg = bgStyle?.color ?? "#ffffff";
  const ancestorsHaveShapes =
    showMaster && (hasVisibleShapes(ancestors.masterXml) || hasVisibleShapes(ancestors.layoutXml));
  if (!ancestorsHaveShapes) {
    const wasmSlide = tryParsePptxSlideWithWasm(slideIndex, slideXml, bg, rels, forceWasmDeck);
    if (wasmSlide) return wasmSlide;
  }
  const styleCascade = buildPptxTextStyleCascade(
    presXml,
    ancestors.masterXml,
    ancestors.layoutXml,
    theme,
  );
  const emptyEls = (): ReturnType<typeof walkShapeTree> => ({
    textBoxes: [],
    images: [],
    tables: [],
    charts: [],
    connectors: [],
    elements: [],
  });
  const baseEls = emptyEls();
  if (showMaster && ancestors.masterXml) {
    const m = walkShapeTree(ancestors.masterXml, {
      rels: ancestors.masterRels,
      chartMap,
      theme,
      slideNumber: displaySlideNumber,
      styleCascade,
      skipPlaceholders: true,
    });
    baseEls.textBoxes.push(...m.textBoxes);
    baseEls.images.push(...m.images);
    baseEls.connectors.push(...m.connectors);
    baseEls.elements.push(...m.elements);
  }
  if (showMaster && ancestors.layoutXml) {
    const l = walkShapeTree(ancestors.layoutXml, {
      rels: ancestors.layoutRels,
      chartMap,
      theme,
      slideNumber: displaySlideNumber,
      styleCascade,
      skipPlaceholders: true,
    });
    baseEls.textBoxes.push(...l.textBoxes);
    baseEls.images.push(...l.images);
    baseEls.connectors.push(...l.connectors);
    baseEls.elements.push(...l.elements);
  }
  const own = walkShapeTree(slideXml, {
    rels,
    chartMap,
    theme,
    slideNumber: displaySlideNumber,
    layoutBoxes: ancestors.layoutBoxes,
    masterBoxes: ancestors.masterBoxes,
    styleCascade,
  });
  const textBoxes = [...baseEls.textBoxes, ...own.textBoxes];
  const images = [...baseEls.images, ...own.images];
  const tables = [...baseEls.tables, ...own.tables];
  const charts = [...baseEls.charts, ...own.charts];
  const connectors = [...baseEls.connectors, ...own.connectors];
  const elements = [...baseEls.elements, ...own.elements];
  const title = pickSlideTitle(own.textBoxes, textBoxes, displaySlideNumber);
  return {
    slideIndex,
    title,
    backgroundColor: bg,
    ...(bgStyle?.gradient ? { backgroundGradient: bgStyle.gradient } : {}),
    ...(bgStyle?.imagePath ? { backgroundImagePath: bgStyle.imagePath } : {}),
    textBoxes,
    images,
    tables,
    ...(charts.length > 0 ? { charts } : {}),
    ...(connectors.length > 0 ? { connectors } : {}),
    ...(elements.length > 0 ? { elements } : {}),
  };
}

const UNRENDERED_AV_RE = /\.(?:mp4|mov|avi|wmv|mkv|webm|m4v|mp3|wav|m4a|ogg|flac)$/i;

function assertPptxArchiveBudget(entries: readonly ZipEntryMeta[]): void {
  let total = 0;
  for (const entry of entries) {
    if (UNRENDERED_AV_RE.test(entry.name)) continue;
    total += entry.uncompressedSize;
    if (total > ZIP_MAX_TOTAL_BYTES) {
      throw new VellumError(
        "DOCUMENT_OPEN_FAILED",
        `ZIP archive exceeds maximum decompressed size limit (${ZIP_MAX_TOTAL_BYTES} bytes).`,
      );
    }
  }
}

function collectOversizedUnreferencedWarnings(
  entries: readonly ZipEntryMeta[],
  referenced: ReadonlySet<string>,
): string[] {
  const lowerRef = new Set([...referenced].map((p) => p.toLowerCase()));
  const out: string[] = [];
  for (const entry of entries) {
    if (
      entry.name.toLowerCase().startsWith("ppt/media/") &&
      !lowerRef.has(entry.name.toLowerCase()) &&
      entry.uncompressedSize > ZIP_MAX_ENTRY_BYTES
    ) {
      out.push(`Skipped oversized unreferenced media "${entry.name}".`);
    }
  }
  return out;
}

function collectPresentationMediaPaths(slides: readonly PptxSlide[]): Set<string> {
  const referenced = new Set<string>();
  for (const s of slides) {
    if (s.backgroundImagePath) referenced.add(s.backgroundImagePath);
    for (const img of s.images) referenced.add(img.mediaPath);
    for (const tb of s.textBoxes) {
      if (tb.fillImagePath) referenced.add(tb.fillImagePath);
    }
  }
  return referenced;
}

async function loadReferencedMedia(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  slides: readonly PptxSlide[],
  budget: ZipReadBudget,
): Promise<{ media: Map<string, Uint8Array>; warnings: string[] }> {
  const referencedMedia = collectPresentationMediaPaths(slides);
  const media = new Map<string, Uint8Array>();
  const warnings: string[] = [];
  for (const path of referencedMedia) {
    const entry = findEntry(entries, path);
    if (!entry) continue;
    try {
      const data = await readZipEntryBytes(bytes, entry, { budget });
      media.set(entry.name, data);
      if (entry.name !== path) media.set(path, data);
    } catch (err) {
      if (err instanceof VellumError && err.code === "OFFICE_FALLBACK_LIMIT") throw err;
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Skipped media "${path}": ${msg}`);
    }
  }
  warnings.push(
    ...collectOversizedUnreferencedWarnings(entries, referencedMedia),
    ...collectUnrenderableMediaWarnings([...referencedMedia], media),
  );
  return { media, warnings };
}

async function loadPptxCharts(entries: ZipEntryMeta[], bytes: Uint8Array, budget: ZipReadBudget) {
  const chartMap = new Map<string, OoxmlChart>();
  const chartWarnings: string[] = [];
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (!/^ppt\/charts\/.*\.xml$/.test(lower)) continue;
    const parsed = parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget }));
    for (const w of parsed.warnings ?? [])
      chartWarnings.push(`Chart skipped (${entry.name}): ${w}`);
    chartMap.set(lower, parsed);
  }
  return { chartMap, chartWarnings };
}

export async function parsePptxArchive(
  bytes: Uint8Array,
  fileName: string,
  useFallbackLimits = false,
): Promise<PptxParsedPresentation> {
  const { entries, budget } = openOfficeArchive(bytes, useFallbackLimits);
  assertPptxArchiveBudget(entries);
  const title = fileName.replace(/\.pptx$/i, "") || "Presentation";
  const { chartMap, chartWarnings } = await loadPptxCharts(entries, bytes, budget);

  const presXml = await loadOptionalXml(bytes, entries, "ppt/presentation.xml", budget);
  const size = parseSlideSize(presXml);
  const presRelsXml = await loadOptionalXml(
    bytes,
    entries,
    "ppt/_rels/presentation.xml.rels",
    budget,
  );
  const presRels = presRelsXml ? parsePptxRels(presRelsXml, "ppt") : new Map<string, string>();
  const { slidePaths, duplicateCount } = collectSlidePathsWithCount(presXml, presRels, entries);
  const xmlCache = new Map<string, string>();
  const slides: PptxSlide[] = [];
  const visibleIndexByPath = new Map<string, number>();
  let hiddenCount = 0;
  const firstSlideNum = parseFirstSlideNum(presXml);
  for (let rawIdx = 0; rawIdx < slidePaths.length; rawIdx++) {
    const path = slidePaths[rawIdx] ?? "";
    const slideXml = await loadOptionalXml(bytes, entries, path, budget);
    if (!slideXml) continue;
    if (isSlideHidden(slideXml)) {
      hiddenCount += 1;
      continue;
    }
    const file = path.split("/").pop() ?? "";
    const relsXml = await loadOptionalXml(bytes, entries, `ppt/slides/_rels/${file}.rels`, budget);
    const rels = relsXml ? parsePptxRels(relsXml, "ppt/slides") : new Map<string, string>();
    const ancestors = await loadSlideAncestors(bytes, entries, rels, xmlCache, budget);
    const theme = await resolveThemeColors(
      bytes,
      entries,
      ancestors.masterXml,
      ancestors.masterRels,
      budget,
    );
    visibleIndexByPath.set(path.replace(/^\/+/, "").toLowerCase(), slides.length);
    slides.push(
      buildSlideObject(
        slides.length,
        firstSlideNum + rawIdx,
        slideXml,
        presXml,
        rels,
        chartMap,
        ancestors,
        theme,
        slidePaths.length >= 20,
      ),
    );
  }
  resolvePptxSlideJumpTargets(slides, visibleIndexByPath);

  // Decompress only media referenced by slides/backgrounds/shapes so oversized videos don't block opening (#1452).
  const { media, warnings } = await loadReferencedMedia(bytes, entries, slides, budget);
  warnings.push(...chartWarnings);
  if (hiddenCount > 0) warnings.push(`Skipped ${hiddenCount} hidden slide(s).`);
  if (duplicateCount > 0) warnings.push(`Skipped ${duplicateCount} duplicate slide reference(s).`);
  return {
    title,
    slideWidthPt: size.width,
    slideHeightPt: size.height,
    slides,
    media,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
