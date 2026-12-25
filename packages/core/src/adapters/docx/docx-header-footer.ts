import { readZipEntryText, type ZipEntryMeta, type ZipReadBudget } from "../office-zip.js";
import { resolveWordPath } from "./docx-notes.js";
import type { DocxPageSetup, DocxRelationship } from "./docx-types.js";
import { decodeXmlEntities, getXmlAttr, matchTagBlocks, resolveToggle } from "./docx-xml.js";

export const DOCX_FIELD_PAGE_TOKEN = "\uE000PAGE\uE001";
export const DOCX_FIELD_NUMPAGES_TOKEN = "\uE000NUMPAGES\uE001";

export interface DocxHeaderFooterSet {
  defaultText: string;
  firstText?: string;
  evenText?: string;
  differentFirstPage?: boolean;
  differentOddEven?: boolean;
}

function classifyFieldInstr(instr: string): string | null {
  if (/\bNUMPAGES\b/i.test(instr)) return DOCX_FIELD_NUMPAGES_TOKEN;
  if (/\bPAGE\b/i.test(instr)) return DOCX_FIELD_PAGE_TOKEN;
  return null;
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
  if (tag === "w:t") {
    const suppressed = stack.some((f) => !f.inResult || f.token !== null);
    if (!suppressed) out.push(decodeXmlEntities(body ?? ""));
  }
}

/**
 * Extracts a header/footer template preserving literal `"PAGE"` / `"NUMPAGES"` words while
 * replacing actual `w:fldSimple` and complex `w:fldChar` `PAGE`/`NUMPAGES` fields with sentinels.
 */
export function extractHeaderFooterTemplate(xml: string): string {
  const out: string[] = [];
  const stack: FieldFrame[] = [];
  const tokenPattern =
    /<(w:fldSimple|w:fldChar|w:instrText|w:t)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  let match = tokenPattern.exec(xml);
  while (match !== null) {
    processHeaderToken(match[1] ?? "", match[2] ?? "", match[3], stack, out);
    match = tokenPattern.exec(xml);
  }
  return out.join("").trim();
}

/** Expands only sentinel page-number tokens, leaving ordinary `PAGE` / `NUMPAGES` text untouched. */
export function expandHeaderFooterTemplate(
  template: string,
  pageNumber: number,
  totalPages: number,
): string {
  return template
    .replaceAll(DOCX_FIELD_NUMPAGES_TOKEN, String(totalPages))
    .replaceAll(DOCX_FIELD_PAGE_TOKEN, String(pageNumber));
}

/** Selects the `first`, `even`, or `default` header/footer for a 1-based page and expands fields. */
export function resolveHeaderFooterForPage(
  set: DocxHeaderFooterSet | undefined,
  fallbackText: string,
  pageNumber: number,
  totalPages: number,
  sectionPageNumber = pageNumber,
): string {
  if (!set) return expandHeaderFooterTemplate(fallbackText, pageNumber, totalPages);
  let chosen = set.defaultText;
  if (sectionPageNumber === 1 && set.differentFirstPage) {
    chosen = set.firstText ?? "";
  } else if (pageNumber % 2 === 0 && set.differentOddEven && set.evenText !== undefined) {
    chosen = set.evenText;
  }
  return expandHeaderFooterTemplate(chosen, pageNumber, totalPages);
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
  const byType: Record<string, string> = {};
  for (const ref of matchTagBlocks(sectXml, refTag)) {
    const relId = getXmlAttr(ref.header, "r:id") ?? "";
    const target = rels.get(relId)?.target;
    if (!target) continue;
    const rawType = (getXmlAttr(ref.header, "w:type") ?? "default").toLowerCase();
    const entry = byName.get(resolveWordPath(target).toLowerCase());
    const xml = entry ? await readZipEntryText(bytes, entry, { budget }) : "";
    if (!(rawType in byType)) byType[rawType] = extractHeaderFooterTemplate(xml);
  }
  const hasTitlePg = resolveToggle(sectXml, "w:titlePg", false);
  const hasEvenOdd = resolveToggle(settingsXml, "w:evenAndOddHeaders", false);
  const firstText = byType.first !== undefined ? byType.first : previous?.firstText;
  const evenText = byType.even !== undefined ? byType.even : previous?.evenText;
  return {
    defaultText: byType.default !== undefined ? byType.default : (previous?.defaultText ?? ""),
    ...(firstText !== undefined ? { firstText } : {}),
    ...(evenText !== undefined ? { evenText } : {}),
    ...(hasTitlePg ? { differentFirstPage: true } : {}),
    ...(hasEvenOdd ? { differentOddEven: true } : {}),
  };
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
