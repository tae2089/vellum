import { VellumError } from "../../errors.js";
import { resolveOfficeAlternates } from "../office-alternates.js";
import { formatChartWarnings } from "../office-chart/chart-warnings.js";
import { type OoxmlChart, parseOoxmlChartXml } from "../office-charts-omml.js";
import { DOCX_MAX_BLOCKS, DOCX_MAX_TABLES } from "../office-limits.js";
import { matchBalancedTags } from "../office-xml-balance.js";
import {
  readZipEntryBytes,
  readZipEntryText,
  type ZipEntryMeta,
  type ZipReadBudget,
} from "../office-zip.js";
import { parseFootnotesXml, resolveWordPath } from "./docx-notes.js";
import { prepareParagraphXml } from "./docx-page/paragraph-xml.js";
import { shapeColors } from "./docx-page/shape-colors.js";
import { fitGroup, type GroupBlock } from "./docx-page/shape-group.js";
import { fittedHeight, type TextboxContent } from "./docx-page/textbox.js";
import { htmlChunkToWordXml } from "./docx-table/html-chunk.js";
import type { DocxBlock, DocxPageSetup, DocxRelationship, DocxTable } from "./docx-types.js";
import { getXmlAttr, matchTagBlocks, resolveToggle } from "./docx-xml.js";

export type ParsedParagraphResult = {
  blocks: DocxBlock[];
  sectPr?: DocxPageSetup & { sectionType?: string };
  sectPrXml?: string;
};

export interface ParsedDocxSection {
  blocks: DocxBlock[];
  pageSetup: DocxPageSetup;
  sectPrXml?: string;
  continuous?: boolean;
  sectionType?: string;
}

function flattenSectionBlocks(sections: ParsedDocxSection[]): DocxBlock[] {
  const blocks: DocxBlock[] = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec) continue;
    if (i > 0) {
      blocks.push({
        kind: "sectionBreak",
        pageSetup: sec.pageSetup,
        ...(sec.continuous ? { continuous: true } : {}),
        ...(sec.sectionType ? { sectionType: sec.sectionType } : {}),
      });
    }
    blocks.push(...sec.blocks);
  }
  return blocks;
}

function toParsedSection(
  blocks: DocxBlock[],
  sectPr: DocxPageSetup & { sectionType?: string },
  sectPrXml?: string,
): ParsedDocxSection {
  const { sectionType, ...pageSetup } = sectPr;
  return {
    blocks,
    pageSetup,
    ...(sectPrXml !== undefined ? { sectPrXml } : {}),
    ...(sectionType === "continuous" ? { continuous: true } : {}),
    ...(sectionType ? { sectionType } : {}),
  };
}

type BoxShape = { textbox?: TextboxContent; widthPt?: number; heightPt?: number };

/** Parses the tables each text box of the new blocks holds (#2596). */
function attachBoxTables(blocks: unknown, parse: (tblXml: string) => DocxTable): void {
  if (!blocks || typeof blocks !== "object" || ArrayBuffer.isView(blocks)) return;
  const shape = blocks as BoxShape;
  if (shape.textbox?.tableXml.length) {
    shape.textbox.tables = shape.textbox.tableXml.map(parse);
    // An auto-fit box was sized without its tables: give the flow their room too.
    if (shape.textbox.autoFit) {
      shape.heightPt = fittedHeight(shape.textbox, shape.widthPt ?? 0, shape.heightPt ?? 0);
    }
  }
  for (const child of Object.values(blocks)) attachBoxTables(child, parse);
  // The tables of its members may make a group taller too.
  if ("members" in blocks) fitGroup(blocks as GroupBlock);
}

/** Its own fill or line, or the one its `wps:style` names (#3426). */
function isPaintedBox(drawing: string): boolean {
  return matchTagBlocks(drawing, "wps:wsp").some((wsp) => {
    const spPr = matchTagBlocks(wsp.body, "wps:spPr")[0]?.body ?? "";
    const { fill, stroke } = shapeColors(spPr, wsp.body);
    return fill !== undefined || stroke !== undefined || /<a:(?:solidFill|gradFill)\b/.test(spPr);
  });
}

/** A box taller than a page cannot show its table: its rows go on in the body instead. */
const MAX_BOX_ROWS = 30;

/** A floating box has a place of its own for its table, painted or not (#3546). */
function staysFloating(drawing: string): boolean {
  if (!drawing.includes("<wp:anchor") || !drawing.includes("<wps:txbx")) return false;
  return (drawing.match(/<w:tr[\s>]/g)?.length ?? 0) <= MAX_BOX_ROWS;
}

function splitParagraphWithTableTextboxes(pXml: string): {
  strippedOuter: string;
  txbxContents: string[];
} | null {
  const containers = matchBalancedTags(pXml, ["w:drawing", "w:pict"]);
  const toStrip: Array<{ start: number; end: number }> = [];
  const txbxContents: string[] = [];
  for (const c of containers) {
    const boxes = matchBalancedTags(c.body, ["w:txbxContent"]);
    // A box that paints a fill or an outline stays whole and lays its table out inside (#2596).
    if (isPaintedBox(c.body) || staysFloating(c.body)) continue;
    const withTbl = boxes.filter((b) => /<w:tbl\b/.test(b.body));
    if (withTbl.length === 0) continue;
    toStrip.push({ start: c.start, end: c.end });
    for (const b of withTbl) txbxContents.push(b.body);
  }
  if (toStrip.length === 0) return null;
  let stripped = "";
  let cursor = 0;
  for (const range of toStrip) {
    stripped += pXml.slice(cursor, range.start);
    cursor = range.end;
  }
  return { strippedOuter: stripped + pXml.slice(cursor), txbxContents };
}

function hasVisibleParagraphContent(pXml: string): boolean {
  return /<(?:w:t|w:subDoc|w:object|w:drawing|w:pict|w:sym|w:br|w:tab|w:hyperlink|m:oMath|w:footnoteReference|w:endnoteReference)\b/.test(
    pXml,
  );
}

/** Splits DOCX body XML into sections preserving per-section page size, margins, and orientation. */
export function parseBodySections(
  bodyXml: string,
  finalSetup: DocxPageSetup & { sectionType?: string },
  parseParagraph: (pXml: string) => ParsedParagraphResult,
  parseTable: (tblXml: string, countNested: () => void) => DocxTable,
  finalSectPrXml?: string,
  onBookmark?: (attrs: string) => void,
): { blocks: DocxBlock[]; firstPageSetup: DocxPageSetup; sections: ParsedDocxSection[] } {
  const sections: ParsedDocxSection[] = [];
  let currentBlocks: DocxBlock[] = [];
  let totalBlocks = 0;
  let tableCount = 0;
  const countTable = () => {
    tableCount += 1;
    if (tableCount > DOCX_MAX_TABLES) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX tables exceed ${DOCX_MAX_TABLES}.`);
    }
  };
  const pushTable = (tblFull: string) => {
    countTable();
    currentBlocks.push(parseTable(tblFull, countTable));
    totalBlocks += 1;
  };
  const pushParagraph = (
    pFull: string,
  ): { sectPr?: DocxPageSetup & { sectionType?: string }; sectPrXml?: string } => {
    const { blocks, sectPr, sectPrXml } = parseParagraph(prepareParagraphXml(pFull));
    attachBoxTables(blocks, (tblXml) => {
      countTable();
      return parseTable(tblXml, countTable);
    });
    currentBlocks.push(...blocks);
    totalBlocks += blocks.length;
    if (totalBlocks > DOCX_MAX_BLOCKS) {
      throw new VellumError("DOCUMENT_OPEN_FAILED", `DOCX blocks exceed ${DOCX_MAX_BLOCKS}.`);
    }
    return { sectPr, sectPrXml };
  };
  const flushSect = (sectPr?: DocxPageSetup & { sectionType?: string }, sectPrXml?: string) => {
    if (!sectPr) return;
    sections.push(toParsedSection(currentBlocks, sectPr, sectPrXml));
    currentBlocks = [];
  };
  const parseContainerNodes = (xml: string) => {
    for (const node of containerBlocks(xml, onBookmark)) {
      if (node.tag === "w:tbl") {
        pushTable(node.full);
        continue;
      }
      const split = splitParagraphWithTableTextboxes(node.full);
      if (!split) {
        const res = pushParagraph(node.full);
        flushSect(res.sectPr, res.sectPrXml);
        continue;
      }
      let deferredSect: { sectPr?: DocxPageSetup & { sectionType?: string }; sectPrXml?: string } =
        {};
      if (hasVisibleParagraphContent(split.strippedOuter)) {
        deferredSect = pushParagraph(split.strippedOuter);
      } else if (/<w:sectPr\b/.test(split.strippedOuter)) {
        deferredSect = parseParagraph(split.strippedOuter);
      }
      for (const boxBody of split.txbxContents) parseContainerNodes(boxBody);
      flushSect(deferredSect.sectPr, deferredSect.sectPrXml);
    }
  };
  parseContainerNodes(resolveOfficeAlternates(bodyXml, "docx"));
  if (currentBlocks.length > 0 || sections.length === 0) {
    sections.push(toParsedSection(currentBlocks, finalSetup, finalSectPrXml));
  }
  const { sectionType: _ignored, ...lastPageSetup } = finalSetup;
  return {
    blocks: flattenSectionBlocks(sections),
    firstPageSetup: sections[0]?.pageSetup ?? lastPageSetup,
    sections,
  };
}

/** Reads `word/media/*` binaries and `word/charts/*.xml` definitions from the DOCX archive. */
export async function readDocxMediaAndCharts(
  entries: ZipEntryMeta[],
  bytes: Uint8Array,
  budget: ZipReadBudget,
  warnings?: string[],
): Promise<{ media: Map<string, Uint8Array>; charts: Map<string, OoxmlChart> }> {
  const media = new Map<string, Uint8Array>();
  const charts = new Map<string, OoxmlChart>();
  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (lower.startsWith("word/media/")) {
      media.set(entry.name, await readZipEntryBytes(bytes, entry, { budget }));
    } else if (/^word\/charts\/.*\.xml$/.test(lower)) {
      const parsed = parseOoxmlChartXml(await readZipEntryText(bytes, entry, { budget }));
      warnings?.push(...formatChartWarnings(parsed, entry.name));
      charts.set(lower, parsed);
    }
  }
  return { media, charts };
}

/** Resolves the DOCX main document part and matching `.rels` path via `_rels/.rels` (#1451). */
export async function resolveDocxMainPartPath(
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  budget: ZipReadBudget,
): Promise<{ docPath: string; relsPath: string }> {
  const relsEntry = byName.get("_rels/.rels");
  const rootRelsXml = relsEntry ? await readZipEntryText(bytes, relsEntry, { budget }) : "";
  let docPath = "word/document.xml";
  if (rootRelsXml) {
    for (const rel of matchTagBlocks(rootRelsXml, "Relationship")) {
      const type = (getXmlAttr(rel.header, "Type") ?? "").toLowerCase();
      const target = getXmlAttr(rel.header, "Target");
      if (type.endsWith("/officedocument") && target) {
        docPath = target.replace(/^\/+/, "");
        break;
      }
    }
  }
  const slash = docPath.lastIndexOf("/");
  const dir = slash >= 0 ? docPath.slice(0, slash) : "";
  const file = slash >= 0 ? docPath.slice(slash + 1) : docPath;
  return { docPath, relsPath: dir ? `${dir}/_rels/${file}.rels` : `_rels/${file}.rels` };
}

function escapeXmlChars(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function textChunkLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

/** Expands `<w:altChunk>` HTML/text fragments into `<w:p>` elements and warns on unsupported formats (#1704). */
export async function expandDocxAltChunks(
  bodyXml: string,
  bytes: Uint8Array,
  byName: Map<string, ZipEntryMeta>,
  rels: Map<string, DocxRelationship>,
  budget: ZipReadBudget,
  warnings: string[],
): Promise<string> {
  const chunks = matchTagBlocks(bodyXml, "w:altChunk");
  if (chunks.length === 0) return bodyXml;
  let out = "";
  let cursor = 0;
  for (const chunk of chunks) {
    out += bodyXml.slice(cursor, chunk.start);
    cursor = chunk.end;
    const rId = getXmlAttr(chunk.header, "r:id") ?? "";
    const target = rels.get(rId)?.target ?? "";
    const lower = target.replace(/^\/+/, "").toLowerCase();
    const isHtml = /\.(?:html|htm|xhtml)$/.test(lower);
    const isTxt = lower.endsWith(".txt");
    const entry = byName.get(lower) ?? byName.get(resolveWordPath(target).toLowerCase());
    if (!entry || (!isHtml && !isTxt)) {
      warnings.push(`Unsupported DOCX altChunk (${target || rId || "unknown"}) omitted.`);
      continue;
    }
    const raw = await readZipEntryText(bytes, entry, { budget });
    if (isHtml) {
      out += htmlChunkToWordXml(raw);
      continue;
    }
    for (const line of textChunkLines(raw)) {
      out += `<w:p><w:r><w:t>${escapeXmlChars(line)}</w:t></w:r></w:p>`;
    }
  }
  return out + bodyXml.slice(cursor);
}

export function collectDocxImagePaths(blocks: DocxBlock[]): string[] {
  return blocks.flatMap((blk) => {
    if (blk.kind === "image") return [blk.mediaPath];
    if (blk.kind === "paragraph")
      return blk.runs.flatMap((run) =>
        run.style.inline?.kind === "image" ? [run.style.inline.mediaPath] : [],
      );
    if (blk.kind !== "table") return [];
    return blk.rows.flatMap((row) =>
      row.flatMap((cell) => [
        ...(cell.media ?? []).filter((m) => m.kind === "image").map((m) => m.mediaPath),
        ...collectDocxImagePaths(cell.paragraphs),
      ]),
    );
  });
}

export function resolvePageBackground(docXml: string, settingsXml: string): string | undefined {
  const bgColorRaw = getXmlAttr(matchTagBlocks(docXml, "w:background")[0]?.header ?? "", "w:color");
  const showBg = settingsXml
    ? resolveToggle(settingsXml, "w:displayBackgroundShape", false)
    : false;
  return showBg && bgColorRaw && /^[0-9a-fA-F]{6}$/.test(bgColorRaw) ? `#${bgColorRaw}` : undefined;
}

export function buildOptionalDocxParts(
  footnotesXml: string,
  endnotesXml: string,
  warnings: string[],
  /** The final view of a paragraph, hidden marks of styles included (#3713). */
  view?: (body: string) => string,
) {
  return {
    ...(footnotesXml ? { footnotes: parseFootnotesXml(footnotesXml, "w:footnote", view) } : {}),
    ...(endnotesXml ? { endnotes: parseFootnotesXml(endnotesXml, "w:endnote", view) } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

function* containerBlocks(xml: string, onBookmark?: (attrs: string) => void) {
  for (const node of matchBalancedTags(xml, ["w:p", "w:tbl", "w:bookmarkStart"])) {
    if (node.tag === "w:bookmarkStart") onBookmark?.(node.attrs);
    else yield node;
  }
}
