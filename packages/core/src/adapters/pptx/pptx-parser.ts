import { lockOfficeParserPath, waitForOfficeWasmReady } from "../../worker/office-wasm-bridge.js";
import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import type { OoxmlChart } from "../office-charts-omml.js";
import { openOfficeArchive } from "../office-parse-limits.js";
import { tryParsePptxSlideWithWasm } from "../office-wasm-helpers.js";
import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { collectSlidePathsWithCount, findEntry, parseSlideSize } from "./pptx-helpers.js";
import { parsePptxRels, resolvePptxSlideJumpTargets } from "./pptx-links.js";
import {
  assertPptxArchiveBudget,
  loadPptxCharts,
  loadReferencedMedia,
} from "./pptx-parser-media.js";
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
): { slide: PptxSlide; parserPath: "ts" | "wasm" } {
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
    if (wasmSlide) return { slide: wasmSlide, parserPath: "wasm" as const };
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
    parserPath: "ts" as const,
    slide: {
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
    },
  };
}

function appendPptxSummaryWarnings(
  warnings: string[],
  chartWarnings: readonly string[],
  duplicateCount: number,
  hiddenCount: number,
): void {
  warnings.push(...chartWarnings);
  if (hiddenCount > 0) warnings.push(`Skipped ${hiddenCount} hidden slide(s).`);
  if (duplicateCount > 0) warnings.push(`Skipped ${duplicateCount} duplicate slide reference(s).`);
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
  let [usedWasm, usedTs] = [false, false];
  if (!(await waitForOfficeWasmReady())) lockOfficeParserPath("ts");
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
    const built = buildSlideObject(
      slides.length,
      firstSlideNum + rawIdx,
      slideXml,
      presXml,
      rels,
      chartMap,
      ancestors,
      theme,
      slidePaths.length >= 20,
    );
    usedWasm = usedWasm || built.parserPath === "wasm";
    usedTs = usedTs || built.parserPath === "ts";
    slides.push(built.slide);
  }
  resolvePptxSlideJumpTargets(slides, visibleIndexByPath);
  const { media, warnings } = await loadReferencedMedia(bytes, entries, slides, budget);
  appendPptxSummaryWarnings(warnings, chartWarnings, duplicateCount, hiddenCount);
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
