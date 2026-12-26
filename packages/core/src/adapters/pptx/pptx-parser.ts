import { getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import { tryParsePptxSlideWithWasm } from "../office-wasm-helpers.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { collectSlidePaths, findEntry, normalizeZipPath, parseSlideSize } from "./pptx-helpers.js";
import { collectPlaceholderBoxes, type PlaceholderBoxMap, walkShapeTree } from "./pptx-shapes.js";
import { buildPptxTextStyleCascade } from "./pptx-text-styles.js";
import { type PptxThemeColors, parseSlideBackground, parseThemeColors } from "./pptx-theme.js";
import type { PptxParsedPresentation, PptxSlide } from "./pptx-types.js";

function parseRels(xml: string, baseDir: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (id && target) rels.set(id, normalizeZipPath(baseDir, target));
  }
  return rels;
}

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
  const layoutRels = layoutRelsXml ? parseRels(layoutRelsXml, "ppt/slideLayouts") : new Map();
  const masterPath = [...layoutRels.values()].find((v) =>
    /slidemasters\/slideMaster\d+\.xml$/i.test(v),
  );
  const masterXml = await getXml(masterPath);
  const masterFile = masterPath?.split("/").pop() ?? "";
  const masterRelsXml = masterFile ? await getXml(`ppt/slideMasters/_rels/${masterFile}.rels`) : "";
  const masterRels = masterRelsXml ? parseRels(masterRelsXml, "ppt/slideMasters") : new Map();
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

function shouldShowMasterShapes(xml: string): boolean {
  const sld = matchTagBlocks(xml, "p:sld")[0];
  if (!sld) return true;
  const val = getXmlAttr(sld.header, "showMasterSp")?.toLowerCase();
  return val !== "0" && val !== "false";
}

async function resolveThemeColors(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  masterXml: string,
  budget: ZipReadBudget,
): Promise<PptxThemeColors> {
  const themeEntry =
    entries.find((e) => /^ppt\/theme\/theme1\.xml$/i.test(e.name)) ??
    entries.find((e) => /^ppt\/theme\/theme\d+\.xml$/i.test(e.name));
  const themeXml = themeEntry ? await readZipEntryText(bytes, themeEntry, { budget }) : "";
  return parseThemeColors(themeXml, masterXml || undefined);
}

function hasVisibleShapes(xml: string): boolean {
  return /<p:(?:sp|pic|graphicFrame|cxnSp)\b/.test(xml);
}

function buildSlideObject(
  slideIndex: number,
  slideXml: string,
  presXml: string,
  rels: Map<string, string>,
  chartMap: Map<string, OoxmlChart>,
  ancestors: SlideAncestors,
  theme: PptxThemeColors,
  forceWasmDeck = false,
): PptxSlide {
  const showMaster = shouldShowMasterShapes(slideXml);
  const bg =
    parseSlideBackground(slideXml, theme) ??
    parseSlideBackground(ancestors.layoutXml, theme) ??
    parseSlideBackground(ancestors.masterXml, theme) ??
    "#ffffff";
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
      slideNumber: slideIndex + 1,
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
      slideNumber: slideIndex + 1,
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
    slideNumber: slideIndex + 1,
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
  const firstTextBox = own.textBoxes.find((tb) => tb.paragraphs.length > 0) ?? textBoxes[0];
  const title = firstTextBox?.paragraphs[0]?.text ?? `Slide ${slideIndex + 1}`;
  return {
    slideIndex,
    title,
    backgroundColor: bg,
    textBoxes,
    images,
    tables,
    ...(charts.length > 0 ? { charts } : {}),
    ...(connectors.length > 0 ? { connectors } : {}),
    ...(elements.length > 0 ? { elements } : {}),
  };
}

export async function parsePptxArchive(
  bytes: Uint8Array,
  fileName: string,
): Promise<PptxParsedPresentation> {
  const entries = listZipEntries(bytes);
  const budget = createZipReadBudget();
  const title = fileName.replace(/\.pptx$/i, "") || "Presentation";
  const media = new Map<string, Uint8Array>();
  const chartMap = new Map<string, OoxmlChart>();

  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.startsWith("ppt/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry, { budget }));
    } else if (/^ppt\/charts\/.*\.xml$/.test(lower)) {
      chartMap.set(lower, parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget })));
    }
  }

  const presXml = await loadOptionalXml(bytes, entries, "ppt/presentation.xml", budget);
  const size = parseSlideSize(presXml);
  const presRelsXml = await loadOptionalXml(
    bytes,
    entries,
    "ppt/_rels/presentation.xml.rels",
    budget,
  );
  const presRels = presRelsXml ? parseRels(presRelsXml, "ppt") : new Map<string, string>();
  const slidePaths = collectSlidePaths(presXml, presRels, entries);

  const xmlCache = new Map<string, string>();
  const slides: PptxSlide[] = [];
  let hiddenCount = 0;

  for (const path of slidePaths) {
    const slideXml = await loadOptionalXml(bytes, entries, path, budget);
    if (!slideXml) continue;
    if (isSlideHidden(slideXml)) {
      hiddenCount += 1;
      continue;
    }
    const file = path.split("/").pop() ?? "";
    const relsXml = await loadOptionalXml(bytes, entries, `ppt/slides/_rels/${file}.rels`, budget);
    const rels = relsXml ? parseRels(relsXml, "ppt/slides") : new Map<string, string>();
    const ancestors = await loadSlideAncestors(bytes, entries, rels, xmlCache, budget);
    const theme = await resolveThemeColors(bytes, entries, ancestors.masterXml, budget);
    slides.push(
      buildSlideObject(
        slides.length,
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

  const warnings = collectUnrenderableMediaWarnings(
    slides.flatMap((s) => s.images.map((img) => img.mediaPath)),
    media,
  );
  if (hiddenCount > 0) warnings.push(`Skipped ${hiddenCount} hidden slide(s).`);
  return {
    title,
    slideWidthPt: size.width,
    slideHeightPt: size.height,
    slides,
    media,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
