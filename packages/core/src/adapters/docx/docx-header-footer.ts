import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { resolveWordPath } from "./docx-notes.js";
import { markDocGrid } from "./docx-page/doc-grid.js";
import { offGridMark } from "./docx-page/header/grid.js";
import type { HeaderBlocks } from "./docx-page/header/measured-height.js";
import { CELL_TAB } from "./docx-page/header/table-mark.js";
import { CELL_BREAK, HEADER_MARK, markHeaderContent } from "./docx-page/header-rich.js";
import { inheritHeaderStyles } from "./docx-page/header-style.js";
import { type HeaderTab, headerTabStops } from "./docx-page/header-tabs.js";
import { extractHeaderFragmentText } from "./docx-page/header-text.js";
import { type DocxWatermark, extractHeaderWatermark } from "./docx-page/header-watermark.js";
import { markMirrorMargins } from "./docx-page/mirror-margins.js";
import { markNoteSettings, readNoteLinks } from "./docx-page/note-settings.js";
import { markPageBorders } from "./docx-page/page-borders.js";
import { formatPageNumber } from "./docx-page/page-number-format.js";
import { themeShapes } from "./docx-page/shape-colors.js";
import { stripAlternateContentFallbacks } from "./docx-run-parser.js";
import { moveGutterToTop } from "./docx-table/gutter.js";
import type { DocxAlign, DocxBlock, DocxPageSetup, DocxRelationship } from "./docx-types.js";
import {
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  parseRelationships,
  resolveToggle,
} from "./docx-xml.js";

export { formatPageNumber, pageNumberFormatWarnings } from "./docx-page/page-number-format.js";
export { type DocxWatermark, extractHeaderWatermark };

export const DOCX_FIELD_PAGE_TOKEN = "\uE000PAGE\uE001";
export const DOCX_FIELD_NUMPAGES_TOKEN = "\uE000NUMPAGES\uE001";

export interface DocxHeaderFooterSet {
  defaultText: string;
  defaultAlign?: DocxAlign;
  firstText?: string;
  firstAlign?: DocxAlign;
  evenText?: string;
  evenAlign?: DocxAlign;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
  /** Tab stops per line of each text above (#2510). */
  tabs?: Partial<Record<"default" | "first" | "even", HeaderTab[][]>>;
  watermark?: DocxWatermark;
  /** The content as body blocks, to measure its height like Word does (#3722). */
  blocks?: HeaderBlocks;
  /** Some pictures, tables, borders or formatting of these parts are not shown (#2511). */
  omitted?: boolean;
}

interface HeaderFooterEntry {
  text: string;
  align: DocxAlign;
  tabs?: HeaderTab[][];
  blocks?: DocxBlock[];
  omitted?: boolean;
}

/** Reads the content of a header or footer part into body blocks. */
export type ReadHeaderBlocks = (
  xml: string,
  rels: Map<string, DocxRelationship> | undefined,
) => DocxBlock[];

/** Shapes, text boxes and embedded objects still have no place in a header. */
function dropsContent(xml: string): boolean {
  // A text watermark is a `w:pict` too, but it is drawn.
  const content = xml.replace(
    /<w:pict\b(?:(?!<\/w:pict>)[\s\S])*?<v:textpath[\s\S]*?<\/w:pict>/g,
    "",
  );
  const drawings = content.match(/<w:drawing>[\s\S]*?<\/w:drawing>/g) ?? [];
  return /<w:(?:pict|object)\b/.test(content) || drawings.some((d) => !d.includes("<a:blip"));
}

export function headerFooterWarnings(
  setups: Iterable<{ headers?: DocxHeaderFooterSet; footers?: DocxHeaderFooterSet } | undefined>,
): string[] {
  for (const setup of setups) {
    if (setup?.headers?.omitted || setup?.footers?.omitted)
      return ["Some DOCX header or footer shapes and embedded objects are not shown."];
  }
  return [];
}

/**
 * Extracts a header/footer template stripping duplicate `mc:AlternateContent` fallbacks,
 * keeping each paragraph on its own line (`\n`), and preserving PAGE/NUMPAGES sentinels (#1464).
 */
export function extractHeaderFooterEntry(
  xml: string,
  stylesXml = "",
  rels?: ReadonlyMap<string, DocxRelationship>,
): HeaderFooterEntry {
  const source = stripAlternateContentFallbacks(xml);
  const lost = dropsContent(source) ? { omitted: true } : {};
  const clean = markHeaderContent(inheritHeaderStyles(source, stylesXml), rels);
  const paras = matchTagBlocks(clean, "w:p");
  if (paras.length === 0) {
    return { text: extractHeaderFragmentText(clean, rels), align: "left", ...lost };
  }
  const lines: string[] = [];
  const tabs: HeaderTab[][] = [];
  let align: DocxAlign = "left";
  for (const p of paras) {
    const jc = getXmlAttr(matchTagBlocks(p.body, "w:jc")[0]?.header ?? "", "w:val");
    const parsedAlign = parseAlign(jc);
    if (parsedAlign && lines.length === 0) align = parsedAlign;
    const t = extractHeaderFragmentText(p.body, rels);
    if (!t) continue;
    lines.push(offGridMark(p.body, stylesXml) + t);
    tabs.push(t.includes("\t") ? headerTabStops(p.body, stylesXml) : []);
  }
  const text = lines.join("\n");
  return { text, align, ...(text.includes("\t") ? { tabs } : {}), ...lost };
}

export function extractHeaderFooterTemplate(xml: string): string {
  return extractHeaderFooterEntry(xml).text;
}

/** Expands only sentinel page-number tokens, leaving ordinary `PAGE` / `NUMPAGES` text untouched. */
export function expandHeaderFooterTemplate(
  template: string,
  pageNumber: number,
  totalPages: number,
  pageNumberFormat?: string,
): string {
  // A field's own `\*` switch wins; NUMPAGES ignores the section format (#2823).
  return template.replace(
    /\uE000(PAGE|NUMPAGES)(?::(\w+))?\uE001/g,
    (_, name: string, format?: string) =>
      name === "PAGE"
        ? formatPageNumber(pageNumber, format ?? pageNumberFormat)
        : formatPageNumber(totalPages, format),
  );
}

export function resolveHeaderFooterEntryForPage(
  set: DocxHeaderFooterSet | undefined,
  fallbackText: string,
  pageNumber: number,
  totalPages: number,
  sectionPageNumber = pageNumber,
  pageNumberFormat?: string,
): HeaderFooterEntry {
  if (!set) {
    return {
      text: expandHeaderFooterTemplate(fallbackText, pageNumber, totalPages, pageNumberFormat),
      align: "left",
    };
  }
  let chosen = set.defaultText;
  let align: DocxAlign = set.defaultAlign ?? "left";
  let tabs = set.tabs?.default;
  if (sectionPageNumber === 1 && set.differentFirstPage) {
    chosen = set.firstText ?? "";
    align = set.firstAlign ?? "left";
    tabs = set.tabs?.first;
  } else if (pageNumber % 2 === 0 && set.differentOddEven && set.evenText !== undefined) {
    chosen = set.evenText;
    align = set.evenAlign ?? "left";
    tabs = set.tabs?.even;
  }
  return {
    text: expandHeaderFooterTemplate(chosen, pageNumber, totalPages, pageNumberFormat),
    align,
    ...(tabs ? { tabs } : {}),
  };
}

/** Selects the `first`, `even`, or `default` header/footer for a 1-based page and expands fields. */
export function resolveHeaderFooterForPage(
  set: DocxHeaderFooterSet | undefined,
  fallbackText: string,
  pageNumber: number,
  totalPages: number,
  sectionPageNumber = pageNumber,
  pageNumberFormat?: string,
): string {
  return resolveHeaderFooterEntryForPage(
    set,
    fallbackText,
    pageNumber,
    totalPages,
    sectionPageNumber,
    pageNumberFormat,
  )
    .text.replaceAll("\t", "    ")
    .replace(HEADER_MARK, "")
    .replaceAll(CELL_BREAK, " ")
    .replaceAll(CELL_TAB, " ")
    .split("\n")
    .filter(Boolean)
    .join("\n");
}

/** A referenced header brings its own tabs; a linked one keeps the previous section's. */
function mergeTabs(byType: Record<string, HeaderFooterEntry>, previous?: DocxHeaderFooterSet) {
  const tabs = { ...previous?.tabs };
  for (const type of ["default", "first", "even"] as const) {
    const entry = byType[type];
    if (entry) tabs[type] = entry.tabs;
  }
  return tabs.default || tabs.first || tabs.even ? tabs : undefined;
}

function mergeBlocks(byType: Record<string, HeaderFooterEntry>, previous?: DocxHeaderFooterSet) {
  const blocks = { ...previous?.blocks };
  for (const type of ["default", "first", "even"] as const) {
    const own = byType[type]?.blocks;
    if (own) blocks[type] = own;
  }
  return Object.keys(blocks).length ? blocks : undefined;
}

function omittedFlag(
  byType: Record<string, HeaderFooterEntry>,
  previous?: DocxHeaderFooterSet,
): { omitted?: boolean } {
  const omitted = Object.values(byType).some((e) => e.omitted) || previous?.omitted;
  return omitted ? { omitted } : {};
}

function mergeHeaderFooterSet(
  byType: Record<string, HeaderFooterEntry>,
  hasTitlePg: boolean,
  hasEvenOdd: boolean,
  previous?: DocxHeaderFooterSet,
  watermark?: DocxWatermark,
): DocxHeaderFooterSet {
  const defEntry = byType.default;
  const firstEntry = byType.first;
  const evenEntry = byType.even;
  const defaultAlign = defEntry?.align ?? previous?.defaultAlign;
  const firstText = firstEntry ? firstEntry.text : previous?.firstText;
  const firstAlign = firstEntry?.align ?? previous?.firstAlign;
  const evenText = evenEntry ? evenEntry.text : previous?.evenText;
  const evenAlign = evenEntry?.align ?? previous?.evenAlign;
  const effWatermark = watermark ?? previous?.watermark;
  const tabs = mergeTabs(byType, previous);
  const lost = omittedFlag(byType, previous);
  const blocks = mergeBlocks(byType, previous);
  return {
    defaultText: defEntry ? defEntry.text : (previous?.defaultText ?? ""),
    ...(defaultAlign ? { defaultAlign } : {}),
    ...(firstText !== undefined ? { firstText } : {}),
    ...(firstAlign ? { firstAlign } : {}),
    ...(evenText !== undefined ? { evenText } : {}),
    ...(evenAlign ? { evenAlign } : {}),
    ...(hasTitlePg ? { differentFirstPage: true } : {}),
    ...(hasEvenOdd ? { differentOddEven: true } : {}),
    ...(tabs ? { tabs } : {}),
    ...(blocks ? { blocks } : {}),
    ...lost,
    ...(effWatermark ? { watermark: effWatermark } : {}),
  };
}

const STYLE_TEXTS = new WeakMap<ZipEntryMeta, Promise<string>>();

/** The styles part is read once for all headers and footers of a document. */
function readStyles(bytes: Uint8Array, entry: ZipEntryMeta, budget: ZipReadBudget) {
  let text = STYLE_TEXTS.get(entry);
  if (!text) {
    text = readZipEntryText(bytes, entry, { budget });
    STYLE_TEXTS.set(entry, text);
  }
  return text;
}

/** `word/header1.xml` -> `word/_rels/header1.xml.rels`, lower-cased like the archive index. */
function partRelsName(part: string): string {
  return part.toLowerCase().replace(/([^/]*)$/, "_rels/$1.rels");
}

function headerEntry(
  xml: string,
  stylesXml: string | undefined,
  rels: Map<string, DocxRelationship> | undefined,
  readBlocks: ReadHeaderBlocks | undefined,
): HeaderFooterEntry {
  const entry = extractHeaderFooterEntry(xml, stylesXml, rels);
  return readBlocks && xml ? { ...entry, blocks: readBlocks(xml, rels) } : entry;
}

/** Parses `w:headerReference` / `w:footerReference` for a single `w:sectPr`, inheriting from `previous`. */
export async function readSectionHeaderFooterSet(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  sectXml: string,
  settingsXml: string,
  rels: Map<string, DocxRelationship>,
  refTag: "w:headerReference" | "w:footerReference",
  budget: ZipReadBudget,
  previous?: DocxHeaderFooterSet,
  readBlocks?: ReadHeaderBlocks,
): Promise<DocxHeaderFooterSet> {
  const byType: Record<string, HeaderFooterEntry> = {};
  const styles = byName.get("word/styles.xml");
  let stylesXml: string | undefined;
  let watermark: DocxWatermark | undefined;
  for (const ref of matchTagBlocks(sectXml, refTag)) {
    const relId = getXmlAttr(ref.header, "r:id") ?? "";
    const target = rels.get(relId)?.target;
    if (!target) continue;
    const rawType = (getXmlAttr(ref.header, "w:type") ?? "default").toLowerCase();
    const entry = byName.get(resolveWordPath(target).toLowerCase());
    const xml = entry ? await readZipEntryText(bytes, entry, { budget }) : "";
    // Read for the tab stops, the styles and the document defaults of the runs.
    if (styles && xml) stylesXml ??= await readStyles(bytes, styles, budget);
    const links = entry && byName.get(partRelsName(entry.name));
    const partRels = links && parseRelationships(await readZipEntryText(bytes, links, { budget }));
    byType[rawType] ??= headerEntry(xml, stylesXml, partRels, readBlocks);
    if (!watermark && refTag === "w:headerReference") watermark = extractHeaderWatermark(xml);
  }
  return mergeHeaderFooterSet(
    byType,
    resolveToggle(sectXml, "w:titlePg", false),
    resolveToggle(settingsXml, "w:evenAndOddHeaders", false),
    previous,
    watermark,
  );
}

/** Parses all `w:headerReference` / `w:footerReference` entries keyed by `first`/`even`/`default`. */
export async function readDocxHeaderFooterSet(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  bodyXml: string,
  settingsXml: string,
  rels: Map<string, DocxRelationship>,
  refTag: "w:headerReference" | "w:footerReference",
  budget: ZipReadBudget,
): Promise<DocxHeaderFooterSet> {
  return readSectionHeaderFooterSet(bytes, byName, bodyXml, settingsXml, rels, refTag, budget);
}

/** Resolves per-section headers and footers with link-to-previous inheritance (#687). */
export async function applySectionHeadersFooters(
  sections: Array<{ pageSetup: DocxPageSetup; sectPrXml?: string; blocks?: unknown }>,
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  settingsXml: string,
  rels: Map<string, DocxRelationship>,
  budget: ZipReadBudget,
  readBlocks?: ReadHeaderBlocks,
): Promise<void> {
  const setups = sections.map((sec) => sec.pageSetup);
  markMirrorMargins(settingsXml, setups);
  moveGutterToTop(settingsXml, setups);
  markNoteSettings(settingsXml, sections);
  markPageBorders(sections);
  markDocGrid(sections);
  const theme = byName.get("word/theme/theme1.xml");
  if (theme) themeShapes(sections, await readZipEntryText(bytes, theme, { budget }));
  await readNoteLinks(bytes, byName, budget, sections[0]?.pageSetup);
  let prevH: DocxHeaderFooterSet | undefined;
  let prevF: DocxHeaderFooterSet | undefined;
  for (const sec of sections) {
    const sXml = sec.sectPrXml ?? "";
    const [h, f] = await Promise.all([
      readSectionHeaderFooterSet(
        bytes,
        byName,
        sXml,
        settingsXml,
        rels,
        "w:headerReference",
        budget,
        prevH,
        readBlocks,
      ),
      readSectionHeaderFooterSet(
        bytes,
        byName,
        sXml,
        settingsXml,
        rels,
        "w:footerReference",
        budget,
        prevF,
        readBlocks,
      ),
    ]);
    sec.pageSetup.headers = h;
    sec.pageSetup.footers = f;
    prevH = h;
    prevF = f;
  }
}
