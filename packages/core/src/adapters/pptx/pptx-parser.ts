import { decodeXmlEntities, getXmlAttr, matchTagBlocks } from "../docx/docx-xml.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { collectUnrenderableMediaWarnings } from "../office-image-bitmap.js";
import {
  createZipReadBudget,
  listZipEntries,
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import {
  collectSlidePaths,
  emuToPt,
  findEntry,
  normalizeZipPath,
  parseSlideSize,
} from "./pptx-helpers.js";
import type {
  PptxChart,
  PptxImage,
  PptxParagraph,
  PptxParsedPresentation,
  PptxSlide,
  PptxTable,
  PptxTextBox,
} from "./pptx-types.js";

function parseRels(xml: string, baseDir: string): Map<string, string> {
  const rels = new Map<string, string>();
  for (const rel of matchTagBlocks(xml, "Relationship")) {
    const id = getXmlAttr(rel.header, "Id");
    const target = getXmlAttr(rel.header, "Target");
    if (id && target) rels.set(id, normalizeZipPath(baseDir, target));
  }
  return rels;
}

interface PptxBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PlaceholderBoxMap {
  byIdx: Map<string, PptxBox>;
  byType: Map<string, PptxBox>;
}

const DEFAULT_BOX: PptxBox = { x: 40, y: 40, width: 640, height: 120 };

function parseOptionalTransform(xml: string): PptxBox | null {
  const xfrm = matchTagBlocks(xml, "a:xfrm")[0] ?? matchTagBlocks(xml, "p:xfrm")[0];
  if (!xfrm) return null;
  const off = matchTagBlocks(xfrm.body, "a:off")[0];
  const ext = matchTagBlocks(xfrm.body, "a:ext")[0];
  if (!off && !ext) return null;
  return {
    x: emuToPt(off ? getXmlAttr(off.header, "x") : null, 40),
    y: emuToPt(off ? getXmlAttr(off.header, "y") : null, 40),
    width: Math.max(20, emuToPt(ext ? getXmlAttr(ext.header, "cx") : null, 640)),
    height: Math.max(16, emuToPt(ext ? getXmlAttr(ext.header, "cy") : null, 80)),
  };
}

function extractPlaceholderRef(xml: string): { type: string | null; idx: string | null } | null {
  const ph = matchTagBlocks(xml, "p:ph")[0];
  if (!ph) return null;
  const type = getXmlAttr(ph.header, "type");
  const idx = getXmlAttr(ph.header, "idx");
  return { type: type ?? (idx ? null : "body"), idx };
}

function collectPlaceholderBoxes(xml: string): PlaceholderBoxMap {
  const byIdx = new Map<string, PptxBox>();
  const byType = new Map<string, PptxBox>();
  for (const sp of matchTagBlocks(xml, "p:sp")) {
    const ref = extractPlaceholderRef(sp.body);
    const box = parseOptionalTransform(sp.body);
    if (!ref || !box) continue;
    if (ref.idx && !byIdx.has(ref.idx)) byIdx.set(ref.idx, box);
    if (ref.type && !byType.has(ref.type)) byType.set(ref.type, box);
  }
  return { byIdx, byType };
}

function lookupPlaceholderBox(
  ref: { type: string | null; idx: string | null },
  map: PlaceholderBoxMap | undefined,
): PptxBox | null {
  if (!map) return null;
  if (ref.idx) {
    const byIdx = map.byIdx.get(ref.idx);
    if (byIdx) return byIdx;
  }
  if (ref.type) {
    const byType = map.byType.get(ref.type);
    if (byType) return byType;
    if (ref.type === "ctrTitle") return map.byType.get("title") ?? null;
    if (ref.type === "subTitle") return map.byType.get("body") ?? null;
  }
  return null;
}

function resolveTransform(
  xml: string,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
): PptxBox {
  const explicit = parseOptionalTransform(xml);
  if (explicit) return explicit;
  const ref = extractPlaceholderRef(xml);
  if (ref) {
    const inherited =
      lookupPlaceholderBox(ref, layoutBoxes) ?? lookupPlaceholderBox(ref, masterBoxes);
    if (inherited) return inherited;
  }
  return { ...DEFAULT_BOX };
}

function parseFirstRunStyle(runBody: string): {
  fontSize: number;
  bold: boolean;
  color: string;
} {
  let fontSize = 16;
  let bold = false;
  let color = "#0f172a";
  const rPr = matchTagBlocks(runBody, "a:rPr")[0];
  if (!rPr) return { fontSize, bold, color };
  const sz = Number.parseInt(getXmlAttr(rPr.header, "sz") ?? "0", 10);
  if (sz > 0) fontSize = sz / 100;
  bold = getXmlAttr(rPr.header, "b") === "1";
  const srgb = matchTagBlocks(rPr.body, "a:srgbClr")[0];
  const hex = srgb ? getXmlAttr(srgb.header, "val") : null;
  if (hex && /^[0-9a-fA-F]{6}$/.test(hex)) color = `#${hex.toLowerCase()}`;
  return { fontSize, bold, color };
}

function parseParagraph(xml: string): PptxParagraph | null {
  const pPr = matchTagBlocks(xml, "a:pPr")[0];
  const algn = pPr ? getXmlAttr(pPr.header, "algn") : null;
  const align = algn === "ctr" ? "center" : algn === "r" ? "right" : "left";

  const runs = matchTagBlocks(xml, "a:r");
  if (runs.length === 0) return null;
  const text = runs
    .map((r) => matchTagBlocks(r.body, "a:t")[0])
    .filter((t): t is NonNullable<typeof t> => Boolean(t))
    .map((t) => decodeXmlEntities(t.body))
    .join("");
  if (!text.trim()) return null;
  const style = parseFirstRunStyle(runs[0]?.body ?? "");
  return { text, ...style, align };
}

function parseShapeTextBox(
  spXml: string,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
): PptxTextBox | null {
  const box = resolveTransform(spXml, layoutBoxes, masterBoxes);
  const txBody = matchTagBlocks(spXml, "p:txBody")[0];
  if (!txBody) return null;
  const paragraphs: PptxParagraph[] = [];
  for (const p of matchTagBlocks(txBody.body, "a:p")) {
    const parsed = parseParagraph(p.body);
    if (parsed) paragraphs.push(parsed);
  }
  return paragraphs.length > 0 ? { ...box, paragraphs } : null;
}

function parsePicture(
  picXml: string,
  rels: Map<string, string>,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
): PptxImage | null {
  const blip = matchTagBlocks(picXml, "a:blip")[0];
  const rId = blip ? getXmlAttr(blip.header, "r:embed") : null;
  const mediaPath = rId ? rels.get(rId) : undefined;
  if (!mediaPath) return null;
  return { ...resolveTransform(picXml, layoutBoxes, masterBoxes), mediaPath };
}

function parseGraphicTable(
  frameXml: string,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
): PptxTable | null {
  const tbl = matchTagBlocks(frameXml, "a:tbl")[0];
  if (!tbl) return null;
  const rows: string[][] = [];
  for (const tr of matchTagBlocks(tbl.body, "a:tr")) {
    const cells = matchTagBlocks(tr.body, "a:tc").map((tc) =>
      matchTagBlocks(tc.body, "a:t")
        .map((t) => decodeXmlEntities(t.body))
        .join(""),
    );
    if (cells.length > 0) rows.push(cells);
  }
  return rows.length > 0 ? { ...resolveTransform(frameXml, layoutBoxes, masterBoxes), rows } : null;
}

function parseSlideBackground(xml: string): string {
  const bg = matchTagBlocks(xml, "p:bg")[0];
  if (!bg) return "#ffffff";
  const srgb = matchTagBlocks(bg.body, "a:srgbClr")[0];
  const hex = srgb ? getXmlAttr(srgb.header, "val") : null;
  return hex && /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex.toLowerCase()}` : "#ffffff";
}

function parseGraphicChart(
  frameXml: string,
  rels: Map<string, string>,
  chartMap: Map<string, OoxmlChart>,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
): PptxChart | null {
  const chartTag = /<c:chart\b[^>]*>/.exec(frameXml);
  const rId = chartTag ? getXmlAttr(chartTag[0], "r:id") : null;
  const target = rId ? rels.get(rId)?.toLowerCase() : undefined;
  const chart = target ? chartMap.get(target) : undefined;
  return chart ? { ...resolveTransform(frameXml, layoutBoxes, masterBoxes), chart } : null;
}

function parseSlide(
  slideIndex: number,
  xml: string,
  rels: Map<string, string>,
  chartMap: Map<string, OoxmlChart>,
  layoutBoxes?: PlaceholderBoxMap,
  masterBoxes?: PlaceholderBoxMap,
): PptxSlide {
  const textBoxes: PptxTextBox[] = [];
  for (const sp of matchTagBlocks(xml, "p:sp")) {
    const tb = parseShapeTextBox(sp.body, layoutBoxes, masterBoxes);
    if (tb) textBoxes.push(tb);
  }

  const images: PptxImage[] = [];
  for (const pic of matchTagBlocks(xml, "p:pic")) {
    const img = parsePicture(pic.body, rels, layoutBoxes, masterBoxes);
    if (img) images.push(img);
  }

  const tables: PptxTable[] = [];
  const charts: PptxChart[] = [];
  for (const frame of matchTagBlocks(xml, "p:graphicFrame")) {
    const tbl = parseGraphicTable(frame.body, layoutBoxes, masterBoxes);
    if (tbl) {
      tables.push(tbl);
      continue;
    }
    const ch = parseGraphicChart(frame.body, rels, chartMap, layoutBoxes, masterBoxes);
    if (ch) {
      charts.push(ch);
      continue;
    }
    const box = resolveTransform(frame.body, layoutBoxes, masterBoxes);
    textBoxes.push({
      ...box,
      paragraphs: [
        {
          text: "[Unsupported graphic element]",
          fontSize: 11,
          bold: false,
          color: "#64748b",
          align: "center",
        },
      ],
    });
  }

  const title = textBoxes[0]?.paragraphs[0]?.text ?? `Slide ${slideIndex + 1}`;
  return {
    slideIndex,
    title,
    backgroundColor: parseSlideBackground(xml),
    textBoxes,
    images,
    tables,
    ...(charts.length > 0 ? { charts } : {}),
  };
}

async function loadSlidePlaceholders(
  bytes: Uint8Array,
  entries: ZipEntryMeta[],
  rels: Map<string, string>,
  cache: Map<string, PlaceholderBoxMap>,
  budget: ZipReadBudget,
): Promise<{ layoutBoxes?: PlaceholderBoxMap; masterBoxes?: PlaceholderBoxMap }> {
  const loadBoxes = async (targetPath: string): Promise<PlaceholderBoxMap | undefined> => {
    const key = targetPath.toLowerCase();
    const cached = cache.get(key);
    if (cached) return cached;
    const entry = findEntry(entries, targetPath);
    if (!entry) return undefined;
    const boxes = collectPlaceholderBoxes(await readZipEntryText(bytes, entry, { budget }));
    cache.set(key, boxes);
    return boxes;
  };
  const layoutPath = [...rels.values()].find((v) => /slidelayouts\/slideLayout\d+\.xml$/i.test(v));
  if (!layoutPath) return {};
  const layoutBoxes = await loadBoxes(layoutPath);
  const layoutFile = layoutPath.split("/").pop() ?? "";
  const layoutRelsEntry = findEntry(entries, `ppt/slideLayouts/_rels/${layoutFile}.rels`);
  if (!layoutRelsEntry) return { layoutBoxes };
  const layoutRels = parseRels(
    await readZipEntryText(bytes, layoutRelsEntry, { budget }),
    "ppt/slideLayouts",
  );
  const masterPath = [...layoutRels.values()].find((v) =>
    /slidemasters\/slideMaster\d+\.xml$/i.test(v),
  );
  const masterBoxes = masterPath ? await loadBoxes(masterPath) : undefined;
  return { layoutBoxes, masterBoxes };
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

  const presEntry = findEntry(entries, "ppt/presentation.xml");
  const presXml = presEntry ? await readZipEntryText(bytes, presEntry, { budget }) : "";
  const size = parseSlideSize(presXml);

  const presRelsEntry = findEntry(entries, "ppt/_rels/presentation.xml.rels");
  const presRels = presRelsEntry
    ? parseRels(await readZipEntryText(bytes, presRelsEntry, { budget }), "ppt")
    : new Map<string, string>();
  const slidePaths = collectSlidePaths(presXml, presRels, entries);

  const placeholderCache = new Map<string, PlaceholderBoxMap>();
  const slides: PptxSlide[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const path = slidePaths[i];
    const slideEntry = path ? findEntry(entries, path) : undefined;
    if (!path || !slideEntry) continue;
    const file = path.split("/").pop() ?? "";
    const relsEntry = findEntry(entries, `ppt/slides/_rels/${file}.rels`);
    const rels = relsEntry
      ? parseRels(await readZipEntryText(bytes, relsEntry, { budget }), "ppt/slides")
      : new Map<string, string>();
    const { layoutBoxes, masterBoxes } = await loadSlidePlaceholders(
      bytes,
      entries,
      rels,
      placeholderCache,
      budget,
    );
    slides.push(
      parseSlide(
        i,
        await readZipEntryText(bytes, slideEntry, { budget }),
        rels,
        chartMap,
        layoutBoxes,
        masterBoxes,
      ),
    );
  }

  const warnings = collectUnrenderableMediaWarnings(
    slides.flatMap((s) => s.images.map((img) => img.mediaPath)),
    media,
  );
  return {
    title,
    slideWidthPt: size.width,
    slideHeightPt: size.height,
    slides,
    media,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
