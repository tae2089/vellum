import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { classifyFieldInstr } from "./docx-field-instruction.js";
import { resolveWordPath } from "./docx-notes.js";
import { type HeaderTab, headerTabStops } from "./docx-page/header-tabs.js";
import { formatPageNumber } from "./docx-page/page-number-format.js";
import { stripAlternateContentFallbacks } from "./docx-run-parser.js";
import type { DocxAlign, DocxPageSetup, DocxRelationship } from "./docx-types.js";
import {
  decodeXmlEntities,
  getXmlAttr,
  matchTagBlocks,
  parseAlign,
  resolveToggle,
} from "./docx-xml.js";

export { formatPageNumber, pageNumberFormatWarnings } from "./docx-page/page-number-format.js";

export const DOCX_FIELD_PAGE_TOKEN = "\uE000PAGE\uE001";
export const DOCX_FIELD_NUMPAGES_TOKEN = "\uE000NUMPAGES\uE001";

export interface DocxWatermark {
  text: string;
  angleDeg: number;
  color: string;
  opacity: number;
}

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
}

function parseVmlOpacity(xml: string): number {
  const raw = getXmlAttr(/<v:fill\b[^>]*>/i.exec(xml)?.[0] ?? "", "opacity");
  if (!raw) return 0.22;
  if (raw.endsWith("%")) {
    const pct = Number.parseFloat(raw.slice(0, -1));
    return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : 0.22;
  }
  if (raw.endsWith("f")) {
    const fixed = Number.parseFloat(raw.slice(0, -1));
    return Number.isFinite(fixed) ? Math.max(0, Math.min(1, fixed / 65536)) : 0.22;
  }
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0.22;
}

function parseWatermarkShape(header: string, body: string): DocxWatermark | undefined {
  const tp = /<v:textpath\b[^>]*>/i.exec(body)?.[0];
  if (!tp) return undefined;
  const text = (getXmlAttr(tp, "string") ?? "").trim();
  if (!text) return undefined;
  const style = getXmlAttr(header, "style") ?? "";
  const rotRaw = /rotation\s*:\s*(-?\d+(?:\.\d+)?)/i.exec(style)?.[1];
  const parsedRot = rotRaw ? Number.parseFloat(rotRaw) : -45;
  const angleDeg = !Number.isFinite(parsedRot)
    ? -45
    : parsedRot > 180
      ? parsedRot - 360
      : parsedRot;
  const rawColor = (getXmlAttr(header, "fillcolor") ?? "#94a3b8").trim();
  const color = /^#?[0-9a-f]{3,6}$/i.test(rawColor)
    ? rawColor.startsWith("#")
      ? rawColor
      : `#${rawColor}`
    : "#94a3b8";
  return { text, angleDeg, color, opacity: parseVmlOpacity(body) };
}

/** Extracts a VML `<v:textpath>` text watermark from a header XML part (#1703). */
export function extractHeaderWatermark(xml: string): DocxWatermark | undefined {
  for (const shape of matchTagBlocks(xml, "v:shape")) {
    const wm = parseWatermarkShape(shape.header, shape.body);
    if (wm) return wm;
  }
  return undefined;
}

interface HeaderFooterEntry {
  text: string;
  align: DocxAlign;
  tabs?: HeaderTab[][];
}

interface FieldFrame {
  instr: string;
  inResult: boolean;
  token: string | null;
}

function handleFldChar(type: string | null, stack: FieldFrame[], out: string[]): void {
  const kind = type?.toLowerCase();
  if (kind === "begin") {
    stack.push({ instr: "", inResult: false, token: null });
    return;
  }
  const top = stack.at(-1);
  if (!top) return;
  if (kind === "separate") {
    top.inResult = true;
    top.token = classifyFieldInstr(top.instr);
    if (top.token) out.push(top.token);
  } else if (kind === "end") {
    stack.pop();
  }
}

function processHeaderToken(
  tag: string,
  attrs: string,
  body: string | undefined,
  stack: FieldFrame[],
  out: string[],
): void {
  if (tag === "w:fldChar") {
    handleFldChar(getXmlAttr(attrs, "w:fldCharType"), stack, out);
    return;
  }
  if (tag === "w:instrText") {
    const top = stack.at(-1);
    if (top && !top.inResult) top.instr += decodeXmlEntities(body ?? "");
    return;
  }
  if (tag === "w:fldSimple") {
    const token = classifyFieldInstr(getXmlAttr(attrs, "w:instr") ?? "");
    if (token) {
      out.push(token);
      return;
    }
    const inner = body ?? "";
    const tPattern = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let m = tPattern.exec(inner);
    while (m !== null) {
      out.push(decodeXmlEntities(m[1] ?? ""));
      m = tPattern.exec(inner);
    }
    return;
  }
  const suppressed = stack.some((f) => !f.inResult || f.token !== null);
  if (suppressed) return;
  if (tag === "w:t") out.push(decodeXmlEntities(body ?? ""));
  else out.push("\t");
}

function extractHeaderFragmentText(xml: string): string {
  const out: string[] = [];
  const stack: FieldFrame[] = [];
  const tokenPattern =
    /<(w:fldSimple|w:fldChar|w:instrText|w:t|w:tab|w:ptab)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  // Tab stop definitions in `w:pPr` are not tabs in the text.
  const content = xml.replace(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/g, "");
  let match = tokenPattern.exec(content);
  while (match !== null) {
    processHeaderToken(match[1] ?? "", match[2] ?? "", match[3], stack, out);
    match = tokenPattern.exec(content);
  }
  const text = out.join("");
  return text.trim() ? text.replace(/^[ \r\n]+|[ \r\n]+$/g, "") : "";
}

/**
 * Extracts a header/footer template stripping duplicate `mc:AlternateContent` fallbacks,
 * keeping each paragraph on its own line (`\n`), and preserving PAGE/NUMPAGES sentinels (#1464).
 */
export function extractHeaderFooterEntry(xml: string, stylesXml = ""): HeaderFooterEntry {
  const clean = stripAlternateContentFallbacks(xml);
  const paras = matchTagBlocks(clean, "w:p");
  if (paras.length === 0) {
    return { text: extractHeaderFragmentText(clean), align: "left" };
  }
  const lines: string[] = [];
  const tabs: HeaderTab[][] = [];
  let align: DocxAlign = "left";
  for (const p of paras) {
    const jc = getXmlAttr(matchTagBlocks(p.body, "w:jc")[0]?.header ?? "", "w:val");
    const parsedAlign = parseAlign(jc);
    if (parsedAlign && lines.length === 0) align = parsedAlign;
    const t = extractHeaderFragmentText(p.body);
    if (!t) continue;
    lines.push(t);
    tabs.push(t.includes("\t") ? headerTabStops(p.body, stylesXml) : []);
  }
  const text = lines.join("\n");
  return { text, align, ...(text.includes("\t") ? { tabs } : {}) };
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
  return template
    .replaceAll("\uE000UPPERROMAN\uE001", formatPageNumber(pageNumber, "upperRoman"))
    .replaceAll("\uE000LOWERROMAN\uE001", formatPageNumber(pageNumber, "lowerRoman"))
    .replaceAll("\uE000TOTALUPPERROMAN\uE001", formatPageNumber(totalPages, "upperRoman"))
    .replaceAll("\uE000TOTALLOWERROMAN\uE001", formatPageNumber(totalPages, "lowerRoman"))
    .replaceAll(DOCX_FIELD_NUMPAGES_TOKEN, formatPageNumber(totalPages))
    .replaceAll(DOCX_FIELD_PAGE_TOKEN, formatPageNumber(pageNumber, pageNumberFormat));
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
  ).text.replaceAll("\t", "    ");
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
    ...(effWatermark ? { watermark: effWatermark } : {}),
  };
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
    if (styles && /<w:tab\b(?![^>]*w:pos)/.test(xml))
      stylesXml ??= await readZipEntryText(bytes, styles, { budget });
    if (!(rawType in byType)) byType[rawType] = extractHeaderFooterEntry(xml, stylesXml);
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
  sections: Array<{ pageSetup: DocxPageSetup; sectPrXml?: string }>,
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  settingsXml: string,
  rels: Map<string, DocxRelationship>,
  budget: ZipReadBudget,
): Promise<void> {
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
      ),
    ]);
    sec.pageSetup.headers = h;
    sec.pageSetup.footers = f;
    prevH = h;
    prevF = f;
  }
}
